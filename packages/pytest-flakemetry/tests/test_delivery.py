"""What reaches the server: the verdict, the size and the key of a run."""

from __future__ import annotations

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
    assert batch()["executions"][0]["status"] == "flaky"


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
    assert execution["status"] == "fail"
    assert "the first try" in execution["error"]["stack"]


@pytest.mark.parametrize("workers", ["0", "2"])
def test_an_internal_error_is_a_failure_outside_the_tests(pytester, run, batch, workers) -> None:
    pytester.makeconftest(
        """
        def pytest_runtest_protocol(item):
            if item.name == "test_second":
                raise RuntimeError("a broken plugin")
        """
    )
    pytester.makepyfile("def test_first(): pass\ndef test_second(): pass")
    run("-n", workers, "--dist", "loadfile")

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
    ("text", "characters"), [("x", MEGABYTE), ("й", MEGABYTE // 3)], ids=["ascii", "cyrillic"]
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
    pytester.makepyfile(failing_with(5 * MEGABYTE))
    result = run(*server.arguments)

    assert set(server.statuses) == {202}
    sent = {execution["title"]: execution for execution in server.executions}
    assert set(sent) == {"test_passes_first", "test_fails", "test_passes_last"}
    assert len(sent["test_fails"]["error"]["stack"]) == 100_000
    assert len(batch()["executions"][1]["error"]["stack"]) == 5 * MEGABYTE
    result.stderr.fnmatch_lines(
        ["flakemetry: left out the end of 1 error text(s), because 1 test(s) alone are over 8 MB"]
    )


def test_a_large_run_of_the_workers_arrives_too(pytester, run, server) -> None:
    pytester.makepyfile(failing_with(MEGABYTE, tests=6))
    run("-n", "2", *server.arguments).assert_outcomes(passed=2, failed=6)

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
