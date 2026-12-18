"""pytest plugin that reports runs to Flakemetry.

Delivery is best-effort by design: a Flakemetry outage must never turn a green
test run red, so every failure here is reported to stderr and swallowed.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from contextlib import contextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, Dict, Iterator, Optional

import pytest

from .collector import FAILED_TO_LOAD, OUTSIDE_THE_TESTS, RunCollector
from .context import (
    CONTRACT_VERSION,
    build_idempotency_key,
    resolve_run_context,
    scope_key_to_content,
)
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
from .refusal import describe_refusal, one_line

XDIST_ASSERTION = "\nassert False"
RUNNING_TEST = "flakemetry_running_test"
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


def last_line(text: str) -> Optional[str]:
    lines = [line for line in text.splitlines() if line.strip()]
    return lines[-1].strip() if lines else None


def running_test_of_crashed_worker(report: Any) -> Optional[str]:
    """Read what the worker ran last, because a crash leaves no report of its own."""
    with suppress(Exception):
        path = Path(report.node.workerinput[RUNNING_TEST])
        node_id, test = json.loads(path.read_text(encoding="utf-8"))
        if report.nodeid == node_id or report.nodeid.startswith(f"{node_id}@"):
            return test
    return None


class FlakemetryPlugin:
    def __init__(self, config: Any) -> None:
        self.config = config
        self.collector = RunCollector()
        self.started_at = datetime.now(timezone.utc)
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
        test = (
            getattr(report, "flakemetry_test", None)
            or running_test_of_crashed_worker(report)
            or self.reported.get(report.nodeid)
        )
        if test is None:
            return identity_from_node_id(report.nodeid)
        self.reported[report.nodeid] = test
        return TestIdentity.from_json(test)

    def pytest_runtest_logreport(self, report: Any) -> None:
        with apart_from_the_run("a result was not recorded"):
            error_message = None
            error_stack = None
            if report.outcome in {"failed", "rerun"}:
                error_stack = str(report.longrepr) if report.longrepr is not None else None
                error_message = last_line(error_stack or "") or "test failed"
            self.collector.record_report(
                test=self._test_of(report),
                outcome=report.outcome,
                duration=getattr(report, "duration", 0.0) or 0.0,
                when=getattr(report, "when", "call"),
                started_at=self.started_at,
                error_message=error_message,
                error_stack=error_stack,
            )

    def pytest_collectreport(self, report: Any) -> None:
        if not report.failed:
            return
        with apart_from_the_run("a file that did not load was not recorded"):
            file_path = getattr(report, "flakemetry_file", None)
            error_stack = str(report.longrepr)
            error_message = last_line(error_stack) or "the tests were not collected"
            self.collector.record_failure_outside_tests(
                file_path=file_path,
                title=FAILED_TO_LOAD if file_path else OUTSIDE_THE_TESTS,
                started_at=self.started_at,
                error_message=re.sub(r"^E\s+", "", error_message),
                error_stack=error_stack,
            )

    def pytest_internalerror(self, excinfo: Any) -> None:
        self.had_internal_error = True
        with apart_from_the_run("an internal error of pytest was not recorded"):
            error_stack = str(excinfo.getrepr(style="native")).rstrip()
            error_stack = error_stack.removesuffix(XDIST_ASSERTION)
            self.collector.record_failure_outside_tests(
                file_path=None,
                title=OUTSIDE_THE_TESTS,
                started_at=self.started_at,
                error_message=last_line(error_stack) or "pytest stopped on an internal error",
                error_stack=error_stack,
            )

    def build_batch(self, status: str) -> Dict[str, Any]:
        context = resolve_run_context()
        executions = self.collector.to_executions()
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
                "startedAt": self.started_at.isoformat().replace("+00:00", "Z"),
                "finishedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            },
            "executions": executions,
        }

    def pytest_sessionfinish(self, exitstatus: int) -> None:
        with apart_from_the_run("the run was not delivered"):
            passed = exitstatus == pytest.ExitCode.OK and not self.had_internal_error
            batch = self.build_batch("passed" if passed else "failed")
            if batch["executions"]:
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
            executions, cut = fit_executions(batch["executions"])
            if cut:
                notice(
                    f"left out the end of {cut} error text(s), "
                    f"because {cut} test(s) alone are over {MAX_REQUEST_BYTES // 1024 // 1024} MB"
                )
            for part in split_batch({**batch, "executions": executions}):
                deliver(endpoint, token, part)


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
        with urllib.request.urlopen(request, timeout=15) as response:
            return int(response.status)
    except urllib.error.HTTPError as error:
        notice(f"upload rejected ({describe_refusal(error, token)})")
    except Exception as error:  # noqa: BLE001 - delivery must never fail the run
        notice(f"upload failed ({one_line(str(error), token)})")
    return None


def _only_lists_tests(config: Any) -> bool:
    return any(
        config.getoption(option, False)
        for option in ("collectonly", "showfixtures", "show_fixtures_per_test")
    )


def pytest_configure(config: Any) -> None:
    if hasattr(config, "workerinput") or _only_lists_tests(config):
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


def test_of(item: Any) -> str:
    params = item.stash[CASE_PARAMS] if CASE_PARAMS in item.stash else params_of(item)
    return identity_of(item, params).to_json()


@pytest.hookimpl(hookwrapper=True, tryfirst=True)
def pytest_runtest_protocol(item: Any) -> Any:
    path = getattr(item.config, "workerinput", {}).get(RUNNING_TEST)
    if path is not None:
        with suppress(Exception):
            Path(path).write_text(json.dumps([item.nodeid, test_of(item)]), encoding="utf-8")
    yield


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item: Any) -> Any:
    """Send the identity of the test with its report, also from an xdist worker."""
    outcome = yield
    report = outcome.get_result()
    with apart_from_the_run("the parameters of a test were not read"):
        report.flakemetry_test = test_of(item)


def pytest_exception_interact(node: Any, call: Any, report: Any) -> None:
    if not isinstance(report, pytest.CollectReport):
        return
    with apart_from_the_run("the name of a file that did not load was not read"):
        conftest = getattr(call.excinfo.value, "path", None)
        report.flakemetry_file = (
            path_from_root(conftest, node.config.rootpath)
            if isinstance(conftest, Path) and conftest.name == "conftest.py"
            else file_of(node)
        )
