"""What reaches the server: the verdict, the size and the key of a run."""

from __future__ import annotations

from typing import List

import pytest

pytest_plugins = ["pytester"]

MEGABYTE = 1024 * 1024


def test_a_run_whose_failures_passed_on_a_rerun_is_passed(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        attempts = []

        def test_flaky():
            attempts.append(1)
            assert len(attempts) == 2
        """
    )
    assert run("--reruns", "1").ret == 0

    assert batch()["run"]["status"] == "passed"
    assert [execution["status"] for execution in batch()["executions"]] == ["fail", "flaky"]


@pytest.mark.parametrize("stop", ["raise KeyboardInterrupt", "pytest.exit('enough')"])
def test_an_interrupted_run_is_failed_and_has_only_the_finished_tests(
    pytester, run, batch, stop: str
) -> None:
    pytester.makepyfile(
        f"""
        import pytest

        def test_finished():
            pass

        def test_interrupted():
            {stop}

        def test_never_started():
            pass
        """
    )
    assert run().ret == pytest.ExitCode.INTERRUPTED

    assert batch()["run"]["status"] == "failed"
    assert [execution["title"] for execution in batch()["executions"]] == ["test_finished"]


def test_a_test_interrupted_before_its_retry_ended_is_a_failure(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        attempts = []

        def test_flaky():
            attempts.append(1)
            if len(attempts) == 2:
                raise KeyboardInterrupt
            assert False, "the first try"
        """
    )
    run("--reruns", "2")

    [execution] = batch()["executions"]
    assert (execution["status"], execution["attempt"]) == ("fail", 1)
    assert "the first try" in execution["error"]["message"]


@pytest.mark.parametrize(
    "arguments", [[], ["-n", "2", "--dist", "loadfile"]], ids=["one-process", "two-workers"]
)
def test_an_internal_error_is_a_failure_outside_the_tests(
    pytester, run, batch, arguments: List[str]
) -> None:
    pytester.makeconftest(
        """
        def pytest_runtest_protocol(item):
            if item.name == "test_second":
                raise RuntimeError("a broken plugin")
        """
    )
    pytester.makepyfile("def test_first(): pass\ndef test_second(): pass")
    run(*arguments)

    assert batch()["run"]["status"] == "failed"
    test, error = batch()["executions"]
    assert (test["title"], test["status"]) == ("test_first", "pass")
    assert (error["filePath"], error["suite"], error["title"], error["status"]) == (
        "unknown",
        "",
        "(error outside the tests)",
        "fail",
    )
    assert error["error"]["message"] == "RuntimeError: a broken plugin"


def test_an_internal_error_before_the_first_test_arrives_too(pytester, run, server) -> None:
    pytester.makeconftest(
        """
        def pytest_collection_modifyitems():
            raise RuntimeError("a broken plugin")
        """
    )
    pytester.makepyfile("def test_first(): pass")
    assert run(*server.arguments).ret == pytest.ExitCode.INTERNAL_ERROR

    assert server.batches[0]["run"]["status"] == "failed"
    assert [execution["title"] for execution in server.executions] == ["(error outside the tests)"]


def test_a_run_that_pytest_fails_without_a_failed_test_is_failed(pytester, run, batch) -> None:
    pytester.makeconftest(
        """
        import pytest

        @pytest.hookimpl(hookwrapper=True)
        def pytest_runtestloop(session):
            yield
            session.testsfailed += 1
        """
    )
    pytester.makepyfile("def test_ok(): pass")
    assert run().ret == 1

    assert batch()["run"]["status"] == "failed"


@pytest.mark.parametrize(("exit_code", "status"), [(0, "passed"), (7, "failed")])
def test_an_exit_code_that_a_plugin_changes_at_the_end_decides(
    pytester, run, batch, exit_code: int, status: str
) -> None:
    pytester.makeconftest(
        f"""
        import pytest

        @pytest.hookimpl(trylast=True)
        def pytest_sessionfinish(session):
            session.exitstatus = {exit_code}
        """
    )
    pytester.makepyfile("def test_fails(): assert False" if exit_code == 0 else "def test(): pass")
    assert run().ret == exit_code

    assert batch()["run"]["status"] == status


def failing_with(characters: int, text: str = "x", tests: int = 1) -> str:
    return f"""
        import pytest

        def test_passes_first():
            pass

        @pytest.mark.parametrize("number", range({tests}))
        def test_fails(number):
            pytest.fail({text!r} * {characters}, pytrace=False)

        def test_passes_last():
            pass
    """


@pytest.mark.parametrize(
    ("text", "characters"), [("x", 2 * MEGABYTE), ("й", MEGABYTE // 3)], ids=["ascii", "cyrillic"]
)
def test_a_run_over_the_limit_of_a_request_arrives_in_parts(
    pytester, run, batch, server, text: str, characters: int
) -> None:
    pytester.makepyfile(failing_with(characters, text, tests=6))
    result = run(*server.arguments)
    result.assert_outcomes(passed=2, failed=6)

    whole = batch()
    key = whole["idempotencyKey"]
    assert len(server.statuses) > 1
    assert set(server.statuses) == {202}
    assert [part["idempotencyKey"] for part in server.batches] == [
        f"{key}-part{number + 1}" for number in range(len(server.batches))
    ]
    assert {part["resource"]["ciRunId"] for part in server.batches} == {key}
    assert server.executions == whole["executions"]


def test_a_part_without_a_failure_is_passed(pytester, run, server) -> None:
    pytester.makepyfile(
        f"""
        import pytest

        @pytest.mark.parametrize("value", ["a" * {5 * MEGABYTE}, "b" * {5 * MEGABYTE}], ids="ab")
        def test_case(value):
            assert value[0] == "a", "not a"
        """
    )
    run("--tb=line", *server.arguments)

    assert server.statuses == [202, 202]
    assert [part["run"]["status"] for part in server.batches] == ["passed", "failed"]


def test_only_the_error_of_a_test_over_the_limit_alone_is_cut(pytester, run, batch, server) -> None:
    pytester.makepyfile(failing_with(9 * MEGABYTE))
    result = run(*server.arguments)

    assert set(server.statuses) == {202}
    sent = {execution["title"]: execution for execution in server.executions}
    assert set(sent) == {"test_passes_first", "test_fails", "test_passes_last"}
    assert len(sent["test_fails"]["error"]["stack"]) == 100_000
    assert len(batch()["executions"][1]["error"]["stack"]) == 9 * MEGABYTE
    result.stderr.fnmatch_lines(
        ["flakemetry: left out the end of 1 error text(s), because 1 test(s) alone are over 8 MB"]
    )


def test_the_attempts_of_a_large_test_arrive_together(pytester, run, batch, server) -> None:
    pytester.makepyfile(failing_with(4 * MEGABYTE))
    result = run("--reruns", "2", *server.arguments)

    assert set(server.statuses) == {202}
    [attempts] = [
        [execution for execution in part["executions"] if execution["title"] == "test_fails"]
        for part in server.batches
    ]
    assert [execution["attempt"] for execution in attempts] == [1, 2, 3]
    assert {len(execution["error"]["stack"]) for execution in attempts} == {100_000}
    assert {len(execution["error"]["stack"]) for execution in batch()["executions"][1:4]} == {
        4 * MEGABYTE
    }
    result.stderr.fnmatch_lines(
        ["flakemetry: left out the end of 3 error text(s), because 1 test(s) alone are over 8 MB"]
    )


def test_a_large_run_of_the_workers_arrives_too(pytester, run, server) -> None:
    pytester.makepyfile(failing_with(2 * MEGABYTE, tests=6))
    run("-n", "2", *server.arguments).assert_outcomes(passed=2, failed=6)

    assert len(server.statuses) > 1
    assert set(server.statuses) == {202}
    assert len(server.executions) == 8


def on_github(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in {"ACTIONS": "true", "RUN_ID": "555", "SHA": "abc1234def"}.items():
        monkeypatch.setenv(f"GITHUB_{name}", value)


@pytest.mark.parametrize("shard", [None, "1"])
def test_two_jobs_of_one_ci_run_have_their_own_keys(
    pytester, run, batch, server, monkeypatch, shard
) -> None:
    on_github(monkeypatch)
    if shard:
        monkeypatch.setenv("FLAKEMETRY_SHARD_INDEX", shard)
    pytester.makepyfile("def test_ok(): pass")
    run(*server.arguments)
    in_the_file = batch()["idempotencyKey"]
    run(*server.arguments)

    first, second = (part["idempotencyKey"] for part in server.batches)
    assert first == in_the_file
    assert first != second
    assert {part["resource"]["ciRunId"] for part in server.batches} == {"555"}
    assert first.startswith("github_actions-555-1-")


def test_a_key_set_by_hand_stays_as_it_is(pytester, run, batch, monkeypatch) -> None:
    on_github(monkeypatch)
    monkeypatch.setenv("FLAKEMETRY_IDEMPOTENCY_KEY", "chosen-by-hand")
    pytester.makepyfile("def test_ok(): pass")
    run()

    assert batch()["idempotencyKey"] == "chosen-by-hand"


def test_the_shard_and_the_variant_of_a_job_arrive_with_it(
    pytester, run, server, monkeypatch
) -> None:
    on_github(monkeypatch)
    for name, value in {"SHARD_INDEX": "2", "SHARD_TOTAL": "3", "VARIANT": "py3.12"}.items():
        monkeypatch.setenv(f"FLAKEMETRY_{name}", value)
    pytester.makepyfile("def test_ok(): pass")
    run(*server.arguments)

    [batch] = server.batches
    assert batch["resource"] == {
        "ciProvider": "github_actions",
        "commitSha": "abc1234def",
        "branch": "local",
        "trigger": "push",
        "ciRunId": "555",
        "shardIndex": 2,
        "shardTotal": 3,
        "variant": "py3.12",
    }


SHARDING = """
    def pytest_addoption(parser):
        for option in {options}:
            parser.addoption(option, type=int)

    def pytest_configure(config):
        config.pluginmanager.register(object(), "{plugin}")
"""


@pytest.mark.parametrize(
    ("plugin", "index", "total", "number"),
    [("pytest-split", "--group", "--splits", 2), ("pytest-shard", "--shard-id", "--num-shards", 1)],
)
def test_the_shard_of_a_plugin_that_splits_the_suite_is_known(
    pytester, run, batch, plugin: str, index: str, total: str, number: int
) -> None:
    pytester.makeconftest(SHARDING.format(options=[index, total], plugin=plugin))
    pytester.makepyfile("def test_ok(): pass")
    run(f"{index}={number}", f"{total}=3")

    resource = batch()["resource"]
    assert (resource["shardIndex"], resource["shardTotal"]) == (2, 3)


@pytest.mark.parametrize(
    ("arguments", "batches"),
    [(["-k", "nothing"], 1), (["no_such_file.py"], 0), (["--collect-only"], 0)],
    ids=["no-tests", "broken-command", "only-listed"],
)
def test_a_shard_without_tests_arrives_so_that_nobody_waits_for_it(
    pytester, run, server, monkeypatch, arguments: List[str], batches: int
) -> None:
    on_github(monkeypatch)
    monkeypatch.setenv("FLAKEMETRY_SHARD_INDEX", "3")
    monkeypatch.setenv("FLAKEMETRY_SHARD_TOTAL", "3")
    pytester.makepyfile("def test_ok(): pass")
    run(*arguments, *server.arguments)

    assert len(server.batches) == batches
    for batch in server.batches:
        assert batch["executions"] == []
        assert batch["run"]["status"] == "failed"
        assert batch["idempotencyKey"] == "github_actions-555-1-3"
