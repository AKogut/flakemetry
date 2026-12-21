"""A run from a machine with a wrong clock gets a time the server takes."""

from __future__ import annotations

import time
from datetime import datetime

import pytest

from pytest_flakemetry.clock import MAX_DURATION_MS, period_of_run, usable_duration

pytest_plugins = ["pytester"]

DAY = 24 * 60 * 60
NEVER_SET = 100.0


def moment(text: str) -> float:
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()


def test_a_real_period_is_kept() -> None:
    now = time.time()
    assert period_of_run(now - 5, now, 3) == (now - 5, now)


@pytest.mark.parametrize("started", [NEVER_SET, time.time() + 3 * DAY], ids=["1970", "ahead"])
def test_an_unreal_start_is_counted_back_from_the_end(started: float) -> None:
    now = time.time()
    assert period_of_run(started, now, 3) == (now - 3, now)


@pytest.mark.parametrize(
    "finished", [NEVER_SET, time.time() + 60 * DAY], ids=["1970", "after-a-month"]
)
def test_an_end_that_cannot_be_stored_is_counted_from_the_start(finished: float) -> None:
    started = time.time() - 5
    assert period_of_run(started, finished, 3) == (started, started + 3)


def test_a_duration_the_server_does_not_take_is_zero() -> None:
    durations = [-1, 0, 1.4, MAX_DURATION_MS, MAX_DURATION_MS + 1, float("nan")]
    assert [usable_duration(duration) for duration in durations] == [0, 0, 1, MAX_DURATION_MS, 0, 0]


CLOCKS = """
    import pytest

    def pytest_configure(config):
        config.pluginmanager.register(Clock(), "clock")

    class Clock:
        @pytest.hookimpl(tryfirst=True, hookwrapper=True)
        def pytest_runtest_makereport(self, item, call):
            if item.name in WRONG:
                call.start = WRONG[item.name]
            yield

    WRONG = {"test_never_set": 100.0, "test_ahead": 4e9, "test_in_the_past": 1.3e9}
"""


def test_a_test_with_an_unreal_start_gets_the_start_of_the_run(pytester, run, batch) -> None:
    pytester.makeconftest(CLOCKS)
    pytester.makepyfile(
        """
        def test_real(): pass
        def test_never_set(): pass
        def test_ahead(): pass
        def test_in_the_past(): pass
        """
    )
    run().assert_outcomes(passed=4)

    started = batch()["run"]["startedAt"]
    real, *others = [execution["startedAt"] for execution in batch()["executions"]]
    assert real > started
    assert others == [started] * 3


def test_a_run_that_began_before_the_clock_was_set_has_a_real_time(pytester, run, batch) -> None:
    pytester.makeconftest(
        """
        def pytest_sessionstart(session):
            session.config.pluginmanager.get_plugin("flakemetry-plugin").started_at = 100.0
        """
    )
    pytester.makepyfile("import time\ndef test_slow(): time.sleep(0.2)")
    before = time.time()
    run().assert_outcomes(passed=1)

    period = batch()["run"]
    [execution] = batch()["executions"]
    assert before - 1 < moment(period["startedAt"]) < moment(period["finishedAt"]) < time.time() + 1
    assert moment(execution["startedAt"]) >= before - 1
