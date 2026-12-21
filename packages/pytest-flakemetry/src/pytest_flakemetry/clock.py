"""Dates the server takes. A device can run its tests before its clock is set."""

from __future__ import annotations

import time
from datetime import datetime, timezone
from typing import Optional, Tuple

FIRST_REAL_DATE = datetime(2000, 1, 1, tzinfo=timezone.utc).timestamp()
LAST_STORED_DATE = datetime(9999, 12, 31, tzinfo=timezone.utc).timestamp()
CLOCK_ERROR_SECONDS = 24 * 60 * 60
MAX_DURATION_MS = 2**31 - 1


def is_real(moment: float, latest: Optional[float] = None) -> bool:
    if latest is None:
        latest = time.time() + CLOCK_ERROR_SECONDS
    return FIRST_REAL_DATE <= moment <= latest


def is_real_in_run(moment: float, run_started: float) -> bool:
    return is_real(moment) and moment >= run_started - CLOCK_ERROR_SECONDS


def usable_duration(milliseconds: float) -> int:
    return round(milliseconds) if 0 < milliseconds <= MAX_DURATION_MS else 0


def iso(moment: float) -> str:
    return datetime.fromtimestamp(moment, timezone.utc).isoformat().replace("+00:00", "Z")


def period_of_run(started: float, finished: float, seconds_of_tests: float) -> Tuple[float, float]:
    seconds_of_tests = min(seconds_of_tests, MAX_DURATION_MS / 1000)
    if not is_real(started):
        started = (finished if is_real(finished) else time.time()) - seconds_of_tests
    is_period = 0 <= finished - started <= MAX_DURATION_MS / 1000
    if not is_period or not is_real(finished, LAST_STORED_DATE):
        finished = started + seconds_of_tests
    return started, finished
