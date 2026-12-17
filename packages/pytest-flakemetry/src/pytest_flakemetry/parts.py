"""Cuts a run into requests the server takes, the way the JavaScript SDK does it."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Tuple

from .context import fit_idempotency_key

MAX_EXECUTIONS_PER_BATCH = 5000
MAX_REQUEST_BYTES = 8 * 1024 * 1024
MAX_EXECUTIONS_BYTES = MAX_REQUEST_BYTES - 64 * 1024
MAX_ERROR_TEXT_LENGTH = 100_000


def encode(value: object) -> bytes:
    return json.dumps(value).encode("utf-8")


def _with_short_error(execution: Dict[str, Any]) -> Dict[str, Any]:
    error = execution["error"]
    return {
        **execution,
        "error": {key: text and text[:MAX_ERROR_TEXT_LENGTH] for key, text in error.items()},
    }


def fit_executions(
    executions: List[Dict[str, Any]], max_bytes: int = MAX_EXECUTIONS_BYTES
) -> Tuple[List[Dict[str, Any]], int]:
    """Cut the error of a test only when that test alone is over the limit."""
    fitted = [
        _with_short_error(execution)
        if execution.get("error") and len(encode(execution)) > max_bytes
        else execution
        for execution in executions
    ]
    cut = sum(after is not before for before, after in zip(executions, fitted))
    return fitted, cut


def split_batch(
    batch: Dict[str, Any],
    limit: int = MAX_EXECUTIONS_PER_BATCH,
    max_bytes: int = MAX_EXECUTIONS_BYTES,
) -> List[Dict[str, Any]]:
    shares: List[List[Dict[str, Any]]] = [[]]
    used = 0
    for execution in batch["executions"]:
        size = len(encode([execution]))
        if shares[-1] and (len(shares[-1]) == limit or used + size > max_bytes):
            shares.append([])
            used = 0
        shares[-1].append(execution)
        used += size
    if len(shares) == 1:
        return [batch]

    def has_failure(executions: List[Dict[str, Any]]) -> bool:
        return any(execution["status"] == "fail" for execution in executions)

    key = batch["idempotencyKey"]
    status = batch["run"]["status"]
    failures_are_known = status == "failed" and has_failure(batch["executions"])
    return [
        {
            **batch,
            "idempotencyKey": fit_idempotency_key(key, f"-part{number}"),
            "resource": {"ciRunId": key, **batch["resource"]},
            "run": {
                **batch["run"],
                "status": "passed" if failures_are_known and not has_failure(share) else status,
            },
            "executions": share,
        }
        for number, share in enumerate(shares, start=1)
    ]
