"""Turns pytest reports into the execution records the ingestion contract expects."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .clock import is_real_in_run, iso, usable_duration
from .failure import Failure
from .identity import TestIdentity

FAILED_TO_LOAD = "(failed to load)"
OUTSIDE_THE_TESTS = "(error outside the tests)"
NO_FILE = "unknown"
CRASH = "???"
FAILED = frozenset({"failed", "rerun"})


@dataclass
class Attempt:
    """One try of a test: its setup, call and teardown."""

    starts: Dict[str, float] = field(default_factory=dict)
    durations: Dict[str, float] = field(default_factory=dict)
    crashed_at: Optional[float] = None
    status: Optional[str] = None
    failure: Optional[Failure] = None
    is_retried: bool = False

    @property
    def started_at(self) -> float:
        phases = ("setup", "call", *self.starts)
        return next(self.starts[phase] for phase in phases if phase in self.starts)

    @property
    def duration_ms(self) -> int:
        if self.crashed_at is not None:
            return usable_duration((self.crashed_at - self.started_at) * 1000)
        return usable_duration(sum(self.durations.values()) * 1000)

    def is_over_before(self, phase: str) -> bool:
        if self.is_retried:
            return phase != "teardown"
        return "teardown" in self.durations and phase != CRASH

    def add(
        self, phase: str, outcome: str, started: float, duration: float, failure: Optional[Failure]
    ) -> None:
        self.starts[phase] = min(started, self.starts.get(phase, started))
        self.durations[phase] = max(duration, self.durations.get(phase, 0.0))
        if phase == CRASH:
            self.crashed_at = started + duration
        if outcome in FAILED:
            self.status = "fail"
            self.failure = self.failure or failure
            self.is_retried = self.is_retried or outcome == "rerun"
        elif self.status != "fail":
            if outcome == "skipped":
                self.status = "skip"
            elif phase == "call":
                self.status = "pass"


@dataclass
class TestRecord:
    test: TestIdentity
    attempts: List[Attempt] = field(default_factory=list)

    def to_executions(self, first_index: int, run_started: float) -> List[Dict[str, Any]]:
        executions: List[Dict[str, Any]] = []
        for attempt in self.attempts:
            status = attempt.status
            if status is None:
                continue
            if status == "pass" and any(tried["status"] == "fail" for tried in executions):
                status = "flaky"
            started = attempt.started_at
            execution: Dict[str, Any] = {
                "filePath": self.test.file_path,
                "suite": self.test.suite,
                "title": self.test.title,
                "status": status,
                "attempt": len(executions) + 1,
                "startedAt": iso(started if is_real_in_run(started, run_started) else run_started),
                "durationMs": attempt.duration_ms,
            }
            if executions:
                execution["retryOfIndex"] = first_index
            if self.test.params:
                execution["params"] = self.test.params
            if attempt.failure:
                execution["error"] = attempt.failure._asdict()
            executions.append(execution)
        return executions


@dataclass
class RunCollector:
    """Accumulates one pytest session.

    A test reports its setup, call and teardown on their own, and all of them
    again on a retry, so the reports are gathered into the attempts of a test.
    A test is known by its identity. The node id is no key: two cases can share
    one, and pytest-xdist changes it.
    """

    records: List[TestRecord] = field(default_factory=list)
    latest: Dict[str, TestRecord] = field(default_factory=dict)

    def record_report(
        self,
        *,
        test: TestIdentity,
        outcome: str,
        duration: float,
        when: str,
        started_at: float,
        failure: Optional[Failure] = None,
        copy: str = "",
    ) -> None:
        attempt = self._attempt_at(test, when, copy)
        attempt.add(when, outcome, started_at, duration, failure)

    def _attempt_at(self, test: TestIdentity, when: str, copy: str) -> Attempt:
        key = f"{copy}{test.to_json()}"
        record = self.latest.get(key)
        if record is not None and not record.attempts[-1].is_over_before(when):
            return record.attempts[-1]
        if record is None or not record.attempts[-1].is_retried:
            record = self.latest[key] = TestRecord(test)
            self.records.append(record)
        record.attempts.append(Attempt())
        return record.attempts[-1]

    def record_failure_outside_tests(
        self, *, file_path: Optional[str], title: str, started_at: float, failure: Failure
    ) -> None:
        test = TestIdentity(file_path=file_path or NO_FILE, suite=file_path or "", title=title)
        key = test.to_json()
        if key not in self.latest:
            attempt = Attempt(starts={"collect": started_at}, status="fail", failure=failure)
            self.latest[key] = TestRecord(test, [attempt])
            self.records.append(self.latest[key])

    @property
    def duration_ms(self) -> int:
        return sum(
            attempt.duration_ms
            for record in self.records
            for attempt in record.attempts
            if attempt.status is not None
        )

    def to_executions(self, run_started: float) -> List[Dict[str, Any]]:
        executions: List[Dict[str, Any]] = []
        for record in self.records:
            executions.extend(record.to_executions(len(executions), run_started))
        return executions
