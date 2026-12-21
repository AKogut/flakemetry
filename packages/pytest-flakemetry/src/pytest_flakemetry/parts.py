"""Cuts a run into requests the server takes, the way the JavaScript SDK does it."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Sequence, Tuple

from .context import fit_idempotency_key

MAX_EXECUTIONS_PER_BATCH = 5000
MAX_REQUEST_BYTES = 8 * 1024 * 1024
MAX_EXECUTIONS_BYTES = MAX_REQUEST_BYTES - 64 * 1024
ERROR_TEXT_LENGTHS = (100_000, 10_000, 1_000)


def encode(value: object) -> bytes:
    return json.dumps(value).encode("utf-8")


def attempts_by_test(executions: Sequence[Dict[str, Any]]) -> List[List[int]]:
    tests: Dict[int, List[int]] = {}
    for index, execution in enumerate(executions):
        first = execution.get("retryOfIndex")
        tests.setdefault(index if first is None else first, []).append(index)
    return list(tests.values())


def has_lasting_failure(executions: Sequence[Dict[str, Any]]) -> bool:
    return any(
        executions[attempts[-1]]["status"] == "fail" for attempts in attempts_by_test(executions)
    )


def _with_short_error(execution: Dict[str, Any], length: int) -> Dict[str, Any]:
    error = execution.get("error")
    if not error or all(len(text or "") <= length for text in error.values()):
        return execution
    return {**execution, "error": {key: text and text[:length] for key, text in error.items()}}


def fit_executions(
    executions: List[Dict[str, Any]], max_bytes: int = MAX_EXECUTIONS_BYTES
) -> Tuple[List[Dict[str, Any]], int, int]:
    """Cut the errors of a test only when that test alone is over the limit."""
    fitted = list(executions)
    tests = 0
    for attempts in attempts_by_test(executions):
        whole = [executions[index] for index in attempts]
        kept = whole
        for length in ERROR_TEXT_LENGTHS:
            if len(encode(kept)) <= max_bytes:
                break
            kept = [_with_short_error(execution, length) for execution in whole]
        tests += kept is not whole
        for index, execution in zip(attempts, kept):
            fitted[index] = execution
    errors = sum(after is not before for before, after in zip(executions, fitted))
    return fitted, errors, tests


def _part_of(executions: List[Dict[str, Any]], indices: List[int]) -> List[Dict[str, Any]]:
    positions = {index: position for position, index in enumerate(indices)}
    return [
        {**executions[index], "retryOfIndex": positions[executions[index]["retryOfIndex"]]}
        if executions[index].get("retryOfIndex") is not None
        else executions[index]
        for index in indices
    ]


def split_batch(
    batch: Dict[str, Any],
    limit: int = MAX_EXECUTIONS_PER_BATCH,
    max_bytes: int = MAX_EXECUTIONS_BYTES,
) -> List[Dict[str, Any]]:
    executions = batch["executions"]
    parts: List[List[int]] = [[]]
    used = 0
    for attempts in attempts_by_test(executions):
        size = len(encode([executions[index] for index in attempts]))
        if parts[-1] and (len(parts[-1]) + len(attempts) > limit or used + size > max_bytes):
            parts.append([])
            used = 0
        parts[-1].extend(attempts)
        used += size
    if len(parts) == 1:
        return [batch]

    key = batch["idempotencyKey"]
    status = batch["run"]["status"]
    failures_are_known = status == "failed" and has_lasting_failure(executions)
    shares = [_part_of(executions, sorted(indices)) for indices in parts]
    return [
        {
            **batch,
            "idempotencyKey": fit_idempotency_key(key, f"-part{number}"),
            "resource": {"ciRunId": key, **batch["resource"]},
            "run": {
                **batch["run"],
                "status": "passed"
                if failures_are_known and not has_lasting_failure(share)
                else status,
            },
            "executions": share,
        }
        for number, share in enumerate(shares, start=1)
    ]
