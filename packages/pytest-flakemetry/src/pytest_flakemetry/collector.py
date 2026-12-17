"""Turns pytest reports into the execution records the ingestion contract expects."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Dict, List, Optional

from .identity import TestIdentity

FAILED_TO_LOAD = "(failed to load)"
OUTSIDE_THE_TESTS = "(error outside the tests)"
NO_FILE = "unknown"


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass
class TestRecord:
    test: TestIdentity
    started_at: datetime
    reruns: int = 0
    duration_ms: int = 0
    outcome: Optional[str] = None
    awaits_retry: bool = False
    error_message: Optional[str] = None
    error_stack: Optional[str] = None


@dataclass
class RunCollector:
    """Accumulates one pytest session.

    A test can report several times — setup, call, teardown, and once per retry
    when pytest-rerunfailures is installed — so records are keyed by the identity
    of the test and folded together rather than appended. The node id is no key:
    two cases can share one, and pytest-xdist changes it.
    """

    records: Dict[str, TestRecord] = field(default_factory=dict)

    def record_report(
        self,
        *,
        test: TestIdentity,
        outcome: str,
        duration: float,
        when: str,
        started_at: datetime,
        error_message: Optional[str] = None,
        error_stack: Optional[str] = None,
    ) -> None:
        record = self.records.setdefault(test.to_json(), TestRecord(test, started_at))
        record.duration_ms += int(round(duration * 1000))

        if outcome == "rerun":
            record.reruns += 1
            record.awaits_retry = True
            record.outcome = "fail"
            record.error_message = error_message
            record.error_stack = error_stack
            return

        if when == "call" or outcome in {"failed", "skipped"}:
            if record.awaits_retry:
                record.awaits_retry = False
                record.outcome = None
                record.error_message = None
                record.error_stack = None
            if outcome == "failed":
                record.outcome = "fail"
                record.error_message = error_message
                record.error_stack = error_stack
            elif outcome == "skipped":
                # A failure in setup already decided the outcome; don't downgrade it.
                if record.outcome != "fail":
                    record.outcome = "skip"
            elif record.outcome not in {"fail", "skip"}:
                record.outcome = "pass"

    def record_failure_outside_tests(
        self,
        *,
        file_path: Optional[str],
        title: str,
        started_at: datetime,
        error_message: str,
        error_stack: str,
    ) -> None:
        test = TestIdentity(file_path=file_path or NO_FILE, suite=file_path or "", title=title)
        self.records.setdefault(
            test.to_json(),
            TestRecord(
                test,
                started_at,
                outcome="fail",
                error_message=error_message,
                error_stack=error_stack,
            ),
        )

    def to_executions(self) -> List[Dict[str, object]]:
        executions: List[Dict[str, object]] = []
        for record in self.records.values():
            status = record.outcome
            if status is None:
                continue
            # Passing only after a retry is the signature of a flaky test.
            if status == "pass" and record.reruns:
                status = "flaky"

            execution: Dict[str, object] = {
                "filePath": record.test.file_path,
                "suite": record.test.suite,
                "title": record.test.title,
                "status": status,
                "attempt": record.reruns + (0 if record.awaits_retry else 1),
                "startedAt": _iso(record.started_at),
                "durationMs": max(record.duration_ms, 0),
            }
            if record.test.params:
                execution["params"] = record.test.params
            if record.error_message:
                execution["error"] = {
                    "message": record.error_message,
                    "stack": record.error_stack,
                }
            executions.append(execution)
        return executions
