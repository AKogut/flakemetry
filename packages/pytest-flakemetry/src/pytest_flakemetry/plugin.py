"""pytest plugin that reports runs to Flakemetry.

Delivery is best-effort by design: a Flakemetry outage must never turn a green
test run red, so every failure here is reported to stderr and swallowed.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from contextlib import contextmanager, suppress
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, Dict, Iterator, Optional

import pytest

from .clock import iso, period_of_run
from .collector import CRASH, FAILED, FAILED_TO_LOAD, OUTSIDE_THE_TESTS, RunCollector
from .context import (
    CONTRACT_VERSION,
    Shard,
    build_idempotency_key,
    resolve_run_context,
    scope_key_to_content,
    shard_of,
)
from .failure import Failure, failure_from_text, failure_of
from .identity import (
    TestIdentity,
    file_of,
    identity_from_node_id,
    identity_of,
    params_of,
    params_of_cases,
    path_from_root,
)
from .parts import MAX_REQUEST_BYTES, encode, fit_executions, split_batch
from .refusal import describe_refusal, is_acknowledged, one_line

XDIST_ASSERTION = "\nassert False"
RUNNING_TEST = "flakemetry_running_test"
NOT_BROKEN = (pytest.ExitCode.OK, pytest.ExitCode.NO_TESTS_COLLECTED)
CASE_PARAMS = pytest.StashKey[Optional[Dict[str, str]]]()


def pytest_addoption(parser: Any) -> None:
    group = parser.getgroup("flakemetry")
    group.addoption(
        "--flakemetry-endpoint",
        default=None,
        help="Flakemetry ingestion endpoint (defaults to FLAKEMETRY_ENDPOINT)",
    )
    group.addoption(
        "--flakemetry-token",
        default=None,
        help="Project ingest token (defaults to FLAKEMETRY_TOKEN)",
    )
    group.addoption(
        "--flakemetry-output",
        default=None,
        help="Write the run batch to this file instead of, or as well as, uploading it",
    )


def notice(message: str) -> None:
    print(f"flakemetry: {message}", file=sys.stderr)


@contextmanager
def apart_from_the_run(consequence: str) -> Iterator[None]:
    try:
        yield
    except Exception as error:  # noqa: BLE001
        notice(f"{consequence} ({error})")


def recall_test_of_crashed_worker(report: Any) -> None:
    """Read what the worker ran last, because a crash leaves no report of its own."""
    with suppress(Exception):
        path = Path(report.node.workerinput[RUNNING_TEST])
        node_id, test, started_at = json.loads(path.read_text(encoding="utf-8"))
        if report.nodeid == node_id or report.nodeid.startswith(f"{node_id}@"):
            report.flakemetry_test = test
            report.flakemetry_started_at = started_at


def shard_of_runner(config: Any) -> Optional[Shard]:
    """Read the options of pytest-split, which counts from one, and pytest-shard, from zero."""
    with suppress(Exception):
        if config.pluginmanager.hasplugin("pytest-split") and config.getoption("splits"):
            return shard_of(config.getoption("group"), config.getoption("splits"))
        if config.pluginmanager.hasplugin("pytest-shard"):
            return shard_of(config.getoption("shard_id") + 1, config.getoption("num_shards"))
    return None


class FlakemetryPlugin:
    def __init__(self, config: Any) -> None:
        self.config = config
        self.collector = RunCollector()
        self.started_at = time.time()
        self.had_internal_error = False
        self.reported: Dict[str, str] = {}
        self.running_tests: Optional[TemporaryDirectory[str]] = None

    @pytest.hookimpl(optionalhook=True)
    def pytest_configure_node(self, node: Any) -> None:
        with apart_from_the_run("a crash of an xdist worker will not name its parameters"):
            if self.running_tests is None:
                self.running_tests = TemporaryDirectory(
                    prefix="flakemetry-", ignore_cleanup_errors=True
                )
                self.config.add_cleanup(self.running_tests.cleanup)
            node.workerinput[RUNNING_TEST] = os.path.join(
                self.running_tests.name, node.workerinput["workerid"]
            )

    def _test_of(self, report: Any) -> TestIdentity:
        test = getattr(report, "flakemetry_test", None) or self.reported.get(report.nodeid)
        if test is None:
            return identity_from_node_id(report.nodeid)
        self.reported[report.nodeid] = test
        return TestIdentity.from_json(test)

    def _copy_of(self, report: Any) -> str:
        """Name the worker when each of them runs every test."""
        if self.config.getoption("dist", None) != "each":
            return ""
        return report.node.gateway.id

    def _failure_of(self, report: Any, fallback: str) -> Failure:
        with apart_from_the_run("the error of a test was not read"):
            return failure_of(report, fallback)
        return Failure(fallback)

    def pytest_runtest_logreport(self, report: Any) -> None:
        with apart_from_the_run("a result was not recorded"):
            now = time.time()
            when = getattr(report, "when", None) or "call"
            duration = getattr(report, "duration", 0.0) or 0.0
            if when == CRASH:
                recall_test_of_crashed_worker(report)
            started_at = getattr(report, "flakemetry_started_at", now - duration)
            has_failed = report.outcome in FAILED
            self.collector.record_report(
                test=self._test_of(report),
                outcome=report.outcome,
                duration=now - started_at if when == CRASH else duration,
                when=when,
                started_at=started_at,
                failure=self._failure_of(report, "test failed") if has_failed else None,
                copy=self._copy_of(report),
            )

    def pytest_collectreport(self, report: Any) -> None:
        if not report.failed:
            return
        with apart_from_the_run("a file that did not load was not recorded"):
            file_path = getattr(report, "flakemetry_file", None)
            self.collector.record_failure_outside_tests(
                file_path=file_path,
                title=FAILED_TO_LOAD if file_path else OUTSIDE_THE_TESTS,
                started_at=getattr(report, "flakemetry_started_at", self.started_at),
                failure=self._failure_of(report, "the tests were not collected"),
            )

    def pytest_internalerror(self, excinfo: Any) -> None:
        self.had_internal_error = True
        with apart_from_the_run("an internal error of pytest was not recorded"):
            error_stack = str(excinfo.getrepr(style="native")).rstrip()
            self.collector.record_failure_outside_tests(
                file_path=None,
                title=OUTSIDE_THE_TESTS,
                started_at=self.started_at,
                failure=failure_from_text(
                    error_stack.removesuffix(XDIST_ASSERTION),
                    "pytest stopped on an internal error",
                    None if error_stack.endswith(XDIST_ASSERTION) else excinfo.typename,
                ),
            )

    def build_batch(self, status: str) -> Dict[str, Any]:
        context = resolve_run_context(shard=shard_of_runner(self.config))
        started_at, finished_at = period_of_run(
            self.started_at, time.time(), self.collector.duration_ms / 1000
        )
        executions = self.collector.to_executions(started_at)
        if context.variant:
            for execution in executions:
                params = execution.get("params") or {}
                variant = "/".join(filter(None, [context.variant, params.get("variant")]))
                execution["params"] = {**params, "variant": variant}
        return {
            "contractVersion": CONTRACT_VERSION,
            "idempotencyKey": scope_key_to_content(build_idempotency_key(context), executions),
            "resource": context.to_resource(),
            "run": {
                "status": status,
                "startedAt": iso(started_at),
                "finishedAt": iso(finished_at),
            },
            "executions": executions,
        }

    @pytest.hookimpl(hookwrapper=True)
    def pytest_sessionfinish(self, session: Any) -> Any:
        """Read the exit code last, because a plugin may change it here."""
        yield
        with apart_from_the_run("the run was not delivered"):
            passed = session.exitstatus == pytest.ExitCode.OK and not self.had_internal_error
            batch = self.build_batch("passed" if passed else "failed")
            is_empty_shard = "shardIndex" in batch["resource"] and session.exitstatus in NOT_BROKEN
            if batch["executions"] or is_empty_shard:
                self.deliver_run(batch)

    def deliver_run(self, batch: Dict[str, Any]) -> None:
        output = self.config.getoption("--flakemetry-output") or os.environ.get(
            "FLAKEMETRY_OUTPUT_FILE"
        )
        if output:
            try:
                with open(output, "w", encoding="utf-8") as handle:
                    json.dump(batch, handle)
            except OSError as error:
                notice(f"could not write {output}: {error}")

        endpoint = self.config.getoption("--flakemetry-endpoint") or os.environ.get(
            "FLAKEMETRY_ENDPOINT"
        )
        token = self.config.getoption("--flakemetry-token") or os.environ.get("FLAKEMETRY_TOKEN")
        if endpoint and token:
            executions, errors, tests = fit_executions(batch["executions"])
            if errors:
                notice(
                    f"left out the end of {errors} error text(s), because "
                    f"{tests} test(s) alone are over {MAX_REQUEST_BYTES // 1024 // 1024} MB"
                )
            for part in split_batch({**batch, "executions": executions}):
                deliver(endpoint, token, part)


class NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_: Any) -> None:
        return None


def deliver(endpoint: str, token: str, batch: Dict[str, object]) -> Optional[int]:
    """Post the batch, reporting but never raising on failure."""
    url = f"{endpoint.rstrip('/')}/v1/ingest"
    request = urllib.request.Request(
        url,
        data=encode(batch),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
        method="POST",
    )
    try:
        opener = urllib.request.build_opener(NoRedirects)
        with opener.open(request, timeout=15) as response:
            if is_acknowledged(response):
                return int(response.status)
            notice(
                f"upload rejected ({response.status}: "
                "no acknowledgement from a Flakemetry server)"
            )
    except urllib.error.HTTPError as error:
        notice(f"upload rejected ({describe_refusal(error, token)})")
    except Exception as error:  # noqa: BLE001 - delivery must never fail the run
        notice(f"upload failed ({one_line(str(error), token)})")
    return None


def _runs_no_tests(config: Any) -> bool:
    return any(
        config.getoption(option, False)
        for option in ("collectonly", "showfixtures", "show_fixtures_per_test", "cacheshow")
    )


def pytest_configure(config: Any) -> None:
    if hasattr(config, "workerinput") or _runs_no_tests(config):
        return
    config.pluginmanager.register(FlakemetryPlugin(config), "flakemetry-plugin")


@pytest.hookimpl(hookwrapper=True, tryfirst=True)
def pytest_pycollect_makeitem() -> Any:
    outcome = yield
    if outcome.excinfo is not None or not isinstance(outcome.get_result(), list):
        return
    with apart_from_the_run("the parameters of a test were not read"):
        items = [item for item in outcome.get_result() if isinstance(item, pytest.Item)]
        for item, params in zip(items, params_of_cases(items)):
            item.stash[CASE_PARAMS] = params


def type_of_collection_error(error: BaseException) -> Optional[str]:
    """Name what the file raised, not the exception that pytest puts around it."""
    if type(error).__name__ in {"CollectError", "ConftestImportFailure"}:
        return type(error.__cause__).__name__ if error.__cause__ else None
    return type(error).__name__


def test_of(item: Any) -> str:
    params = item.stash[CASE_PARAMS] if CASE_PARAMS in item.stash else params_of(item)
    return identity_of(item, params).to_json()


@pytest.hookimpl(hookwrapper=True, tryfirst=True)
def pytest_runtest_setup(item: Any) -> Any:
    """Note each attempt before it starts, for the case that it kills the worker."""
    path = getattr(item.config, "workerinput", {}).get(RUNNING_TEST)
    if path is not None:
        with suppress(Exception):
            running = json.dumps([item.nodeid, test_of(item), time.time()])
            Path(path).write_text(running, encoding="utf-8")
    yield


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item: Any, call: Any) -> Any:
    """Send what only this process knows with the report, also from an xdist worker."""
    outcome = yield
    report = outcome.get_result()
    with apart_from_the_run("the start and the error type of a test were not read"):
        report.flakemetry_started_at = call.start
        report.flakemetry_error_type = call.excinfo.typename if call.excinfo else None
    with apart_from_the_run("the parameters of a test were not read"):
        report.flakemetry_test = test_of(item)


def pytest_exception_interact(node: Any, call: Any, report: Any) -> None:
    if not isinstance(report, pytest.CollectReport):
        return
    with apart_from_the_run("the name of a file that did not load was not read"):
        error = call.excinfo.value
        conftest = getattr(error, "path", None)
        report.flakemetry_file = (
            path_from_root(conftest, node.config.rootpath)
            if isinstance(conftest, Path) and conftest.name == "conftest.py"
            else file_of(node)
        )
        report.flakemetry_started_at = call.start
        report.flakemetry_error_type = type_of_collection_error(error)
