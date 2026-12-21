"""Every try of a test is an execution of its own."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List

import pytest

pytest_plugins = ["pytester"]

in_one_process_and_in_two = pytest.mark.parametrize(
    "arguments", [[], ["-n", "2"]], ids=["one-process", "two-workers"]
)

TRIES = """
    import pathlib
    import time
    import pytest

    def count(name):
        log = pathlib.Path(__file__).with_name(f"{name}.log")
        tries = log.read_text() if log.exists() else ""
        log.write_text(tries + "x")
        return len(tries) + 1
"""


def attempts_of(batch: Dict[str, Any], title: str) -> List[Dict[str, Any]]:
    executions = batch["executions"]
    found = [execution for execution in executions if execution["title"] == title]
    first = executions.index(found[0])
    assert "retryOfIndex" not in found[0]
    assert [execution["retryOfIndex"] for execution in found[1:]] == [first] * (len(found) - 1)
    assert [execution["attempt"] for execution in found] == list(range(1, len(found) + 1))
    return found


def summary(attempts: List[Dict[str, Any]]) -> List[Any]:
    return [(one["status"], (one.get("error") or {}).get("message")) for one in attempts]


def started(execution: Dict[str, Any]) -> float:
    return datetime.fromisoformat(execution["startedAt"].replace("Z", "+00:00")).timestamp()


@in_one_process_and_in_two
def test_each_try_has_its_error_its_start_and_its_duration(
    pytester, run, batch, arguments: List[str]
) -> None:
    pytester.makepyfile(
        TRIES
        + """
    def test_first():
        pass

    def test_pays():
        time.sleep(0.2)
        number = count("pays")
        assert number == 3, f"refused {number}"

    def test_never():
        assert False, f"never {count('never')}"
"""
    )
    run("--reruns", "2", *arguments)

    pays = attempts_of(batch(), "test_pays")
    assert summary(pays) == [
        ("fail", "AssertionError: refused 1 assert 1 == 3"),
        ("fail", "AssertionError: refused 2 assert 2 == 3"),
        ("flaky", None),
    ]
    for one, following in zip(pays, pays[1:]):
        assert 200 <= one["durationMs"] < 1000
        assert started(one) + 0.2 <= started(following)
    assert summary(attempts_of(batch(), "test_never")) == [
        ("fail", f"AssertionError: never {number} assert False") for number in (1, 2, 3)
    ]
    assert summary(attempts_of(batch(), "test_first")) == [("pass", None)]


@in_one_process_and_in_two
def test_a_setup_and_a_teardown_that_failed_once_are_attempts_too(
    pytester, run, batch, arguments: List[str]
) -> None:
    pytester.makepyfile(
        TRIES
        + """
    @pytest.fixture
    def database():
        number = count("database")
        assert number == 2, "not up"

    @pytest.fixture
    def connection():
        yield
        number = count("connection")
        assert number == 2, "still open"

    def test_setup(database):
        pass

    def test_teardown(connection):
        pass
"""
    )
    assert run("--reruns", "2", *arguments).ret == 0

    assert summary(attempts_of(batch(), "test_setup")) == [
        ("fail", "AssertionError: not up assert 1 == 2"),
        ("flaky", None),
    ]
    assert summary(attempts_of(batch(), "test_teardown")) == [
        ("fail", "AssertionError: still open assert 1 == 2"),
        ("flaky", None),
    ]


@in_one_process_and_in_two
def test_a_teardown_that_fails_after_the_test_is_one_failed_execution(
    pytester, run, batch, arguments: List[str]
) -> None:
    pytester.makepyfile(
        """
        import time
        import pytest

        @pytest.fixture
        def connection():
            time.sleep(0.1)
            yield
            time.sleep(0.1)
            raise OSError("still open")

        def test_passes(connection):
            time.sleep(0.1)

        def test_fails(connection):
            assert False, "refused"
        """
    )
    run(*arguments)

    [passes] = attempts_of(batch(), "test_passes")
    [fails] = attempts_of(batch(), "test_fails")
    assert summary([passes]) == [("fail", "OSError: still open")]
    assert summary([fails]) == [("fail", "AssertionError: refused assert False")]
    assert 300 <= passes["durationMs"] < 1000


def test_a_test_that_is_skipped_on_its_retry_is_not_flaky(pytester, run, batch) -> None:
    pytester.makepyfile(
        TRIES
        + """
    def test_gives_up():
        if count("skip") == 2:
            pytest.skip("gave up")
        assert False, "first"
"""
    )
    run("--reruns", "2")

    assert summary(attempts_of(batch(), "test_gives_up")) == [
        ("fail", "AssertionError: first assert False"),
        ("skip", None),
    ]


def test_a_try_cut_short_is_left_out_and_the_ones_before_it_stay(pytester, run, batch) -> None:
    pytester.makepyfile(
        TRIES
        + """
    def test_stopped():
        number = count("stopped")
        if number == 3:
            raise KeyboardInterrupt
        assert False, f"try {number}"
"""
    )
    assert run("--reruns", "5").ret == pytest.ExitCode.INTERRUPTED

    assert summary(attempts_of(batch(), "test_stopped")) == [
        ("fail", "AssertionError: try 1 assert False"),
        ("fail", "AssertionError: try 2 assert False"),
    ]


@in_one_process_and_in_two
def test_a_failed_subtest_belongs_to_the_try_it_ran_in(
    pytester, run, batch, arguments: List[str]
) -> None:
    if pytest.version_tuple < (9, 0):
        pytest.skip("pytest-rerunfailures does not retry subtests here")
    pytester.makepyfile(
        TRIES
        + """
    def test_cases(subtests):
        number = count("cases")
        with subtests.test("first"):
            assert number == 2, f"try {number}"
"""
    )
    run("--reruns", "2", *arguments)

    assert summary(attempts_of(batch(), "test_cases")) == [
        ("fail", "AssertionError: try 1 assert 1 == 2"),
        ("flaky", None),
    ]


def test_every_test_has_its_own_start(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        import time

        def test_first():
            time.sleep(0.3)

        def test_second():
            pass
        """
    )
    run()

    first, second = batch()["executions"]
    assert started(second) >= started(first) + 0.3
    assert batch()["run"]["startedAt"] < first["startedAt"]
    assert second["startedAt"] < batch()["run"]["finishedAt"]
