"""Under pytest-xdist the controller alone delivers what the workers ran."""

from __future__ import annotations

from typing import Any, Dict, List

import pytest
from test_identity import identities, identity

pytest_plugins = ["pytester"]

SUITE = """
    import pytest

    @pytest.mark.parametrize("make", [lambda: 1, object()])
    @pytest.mark.parametrize("browser", ["chrome", "firefox"])
    def test_login(browser, make):
        pass

    class TestCart:
        @pytest.mark.xdist_group("cart")
        def test_pays(self):
            pass
"""


@pytest.mark.parametrize("distribution", ["load", "loadgroup"])
def test_every_test_arrives_once_with_its_parameters(
    pytester, run, batch, server, distribution: str
) -> None:
    pytester.makepyfile(SUITE)
    run("-p", "no:xdist", "-W", "ignore").assert_outcomes(passed=5)
    in_one_process = identities(batch())
    run("-n", "2", "--dist", distribution, *server.arguments).assert_outcomes(passed=5)

    assert server.statuses == [202]
    assert identities(batch()) == identities(server.batches[0]) == in_one_process
    assert batch()["run"]["status"] == "passed"


def test_every_attempt_of_a_retried_test_arrives_once(pytester, run, server) -> None:
    pytester.makepyfile(
        """
        import pathlib
        import pytest

        @pytest.mark.parametrize("name", ["first", "second", "third"])
        def test_passes_on_the_second_try(name):
            seen = pathlib.Path(__file__).with_name(name)
            if not seen.exists():
                seen.touch()
                raise AssertionError("not yet")
        """
    )
    result = run("-n", "2", "--reruns", "2", *server.arguments)

    assert result.ret == 0
    assert server.statuses == [202]
    assert server.batches[0]["run"]["status"] == "passed"
    assert sorted(
        (execution["params"]["name"], execution["status"], execution["attempt"])
        for execution in server.executions
    ) == [
        (name, status, attempt)
        for name in ("first", "second", "third")
        for status, attempt in (("fail", 1), ("flaky", 2))
    ]
    assert_retries_are_linked(server.executions)


def assert_retries_are_linked(executions: List[Dict[str, Any]]) -> None:
    for index, execution in enumerate(executions):
        first = index - execution["attempt"] + 1
        assert execution.get("retryOfIndex", index) == first
        assert identity(executions[first]) == identity(execution)


CRASHES = """
    import os
    import pathlib
    import pytest

    @pytest.mark.parametrize("name", ["crash", "fine", "good"])
    def test_case(name):
        seen = pathlib.Path(__file__).with_name("crashed")
        if name == "crash" and not (seen.exists() and {recovers}):
            seen.touch()
            os._exit(1)
"""


def test_a_test_that_kills_its_worker_is_a_failure_of_that_test(pytester, run, server) -> None:
    pytester.makepyfile(CRASHES.format(recovers=False))
    result = run("-n", "2", *server.arguments)

    assert result.ret == 1
    assert server.statuses == [202]
    assert server.batches[0]["run"]["status"] == "failed"
    by_name = {execution["params"]["name"]: execution for execution in server.executions}
    assert len(server.executions) == 3
    assert {execution["title"] for execution in server.executions} == {"test_case"}
    assert {name: by_name[name]["status"] for name in by_name} == {
        "crash": "fail",
        "fine": "pass",
        "good": "pass",
    }
    assert "crashed while running" in by_name["crash"]["error"]["message"]


def test_a_test_that_kills_its_worker_once_is_flaky_with_reruns(pytester, run, server) -> None:
    pytester.makepyfile(CRASHES.format(recovers=True))
    result = run("-n", "2", "--reruns", "1", *server.arguments)

    assert result.ret == 0
    assert server.batches[0]["run"]["status"] == "passed"
    assert sorted(
        (execution["params"]["name"], execution["status"], execution["attempt"])
        for execution in server.executions
    ) == [("crash", "fail", 1), ("crash", "flaky", 2), ("fine", "pass", 1), ("good", "pass", 1)]
    assert_retries_are_linked(server.executions)
    [crash] = [execution for execution in server.executions if execution["status"] == "fail"]
    assert "crashed while running" in crash["error"]["message"]


@pytest.mark.parametrize(
    "arguments",
    [[], ["--reruns", "1"], ["--dist", "loadgroup"], ["--dist", "loadgroup", "--reruns", "1"]],
    ids=["load", "load-reruns", "loadgroup", "loadgroup-reruns"],
)
@pytest.mark.parametrize("place", ["fixture", "test"])
def test_a_crash_keeps_the_identity_of_the_test(
    pytester, run, batch, place: str, arguments: List[str]
) -> None:
    pytester.makepyfile(
        f"""
        import os
        import pytest

        def crash_in(place, name):
            if place == "{place}" and name == "two" and "PYTEST_XDIST_WORKER" in os.environ:
                os._exit(1)

        @pytest.fixture
        def browser(name):
            crash_in("fixture", name)

        @pytest.mark.xdist_group("browser")
        @pytest.mark.parametrize("name", ["one", "two"])
        def test_case(browser, name):
            crash_in("test", name)
        """
    )
    run("-n", "0").assert_outcomes(passed=2)
    without_a_crash = identities(batch())
    run("-n", "2", *arguments)

    assert sorted(set(identities(batch()))) == without_a_crash
    by_name = {execution["params"]["name"]: execution for execution in batch()["executions"]}
    assert (by_name["one"]["status"], by_name["two"]["status"]) == ("pass", "fail")


def test_a_crash_is_an_attempt_with_its_own_time(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        import os
        import pathlib
        import time

        def test_case():
            log = pathlib.Path(__file__).with_name("log")
            tries = len(log.read_text()) if log.exists() else 0
            log.write_text("x" * (tries + 1))
            assert tries > 0, "the first try"
            time.sleep(0.5)
            if tries == 1:
                os._exit(1)
        """
    )
    assert run("-n", "1", "--reruns", "2").ret == 0

    first, crash, last = batch()["executions"]
    assert [first["status"], crash["status"], last["status"]] == ["fail", "fail", "flaky"]
    assert [first["attempt"], crash["attempt"], last["attempt"]] == [1, 2, 3]
    assert crash["retryOfIndex"] == last["retryOfIndex"] == 0
    assert crash["error"]["message"].startswith("worker 'gw0' crashed while running")
    assert first["startedAt"] < crash["startedAt"] < last["startedAt"]
    assert 500 <= crash["durationMs"] < 5000


def test_a_test_that_every_worker_runs_is_recorded_for_each(pytester, run, batch) -> None:
    pytester.makepyfile(
        """
        import os
        import time
        import pytest

        @pytest.fixture
        def slow():
            yield time.sleep(0.3)
            time.sleep(0.3)

        def test_case(slow):
            assert os.environ["PYTEST_XDIST_WORKER"] == "gw0"
        """
    )
    run("-n", "2", "--dist", "each")

    assert sorted(
        (execution["status"], execution["attempt"]) for execution in batch()["executions"]
    ) == [("fail", 1), ("pass", 1)]


def test_workers_that_disagree_on_the_tests_are_an_error_outside_them(
    pytester, run, server
) -> None:
    pytester.makepyfile(
        """
        import os
        import pytest

        @pytest.mark.parametrize("value", [os.environ["PYTEST_XDIST_WORKER"]])
        def test_case(value):
            pass
        """
    )
    run("-n", "2", *server.arguments)

    assert server.batches[0]["run"]["status"] == "failed"
    [execution] = server.executions
    assert (execution["filePath"], execution["title"]) == ("unknown", "(error outside the tests)")
    assert "Different tests were collected" in execution["error"]["stack"]


def test_a_value_the_workers_cannot_send_does_not_stop_them(pytester, run, batch) -> None:
    pytester.makepyfile(
        r"""
        import pytest

        @pytest.mark.parametrize("value", ["\ud800", "fine"])
        def test_case(value):
            pass
        """
    )
    result = run("-n", "2")

    result.assert_outcomes(passed=2)
    assert len(batch()["executions"]) == 2
