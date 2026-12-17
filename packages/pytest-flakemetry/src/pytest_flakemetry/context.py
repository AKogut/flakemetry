"""Run context resolution, mirroring the JavaScript SDK so a Python run lands
with the same shape as one reported by the Playwright, Vitest or Jest reporters."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional

CONTRACT_VERSION = "0.1.0"

MIN_KEY_LENGTH = 8
MAX_KEY_LENGTH = 128
UNKNOWN_COMMIT = "0000000"
CONTENT_DIGEST_LENGTH = 12

_COMMIT_SHA = re.compile(r"[0-9a-fA-F]{7,40}")
_PR_REF = re.compile(r"refs/pull/(\d+)/")
_VARIANT_UNSAFE = re.compile(r"[^\w.-]+")


def _pick(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    trimmed = value.strip()
    return trimmed or None


def _pr_number(ref: Optional[str]) -> Optional[int]:
    if not ref:
        return None
    match = _PR_REF.search(ref)
    return int(match.group(1)) if match else None


def _commit(*candidates: Optional[str]) -> str:
    named = [candidate for candidate in candidates if candidate]
    for candidate in named:
        if _COMMIT_SHA.fullmatch(candidate):
            return candidate
    if named:
        reason = f"{json.dumps(named[0])} is not a commit SHA"
        print(f"flakemetry: the commit was left out of the run ({reason})", file=sys.stderr)
    return UNKNOWN_COMMIT


def fit_idempotency_key(key: str, suffix: str = "") -> str:
    if MIN_KEY_LENGTH <= len(key) + len(suffix) <= MAX_KEY_LENGTH:
        return f"{key}{suffix}"
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:12]
    room = MAX_KEY_LENGTH - len(suffix) - len(digest) - 1
    return f"{key[:room]}-{digest}{suffix}"


@dataclass(frozen=True)
class RunContext:
    project: str
    commit_sha: str
    branch: str
    ci_provider: str
    trigger: str
    ci_run_id: Optional[str]
    pr_number: Optional[int]
    variant: Optional[str] = None

    def to_resource(self) -> Dict[str, object]:
        resource: Dict[str, object] = {
            "ciProvider": self.ci_provider,
            "commitSha": self.commit_sha,
            "branch": self.branch,
            "trigger": self.trigger,
        }
        if self.ci_run_id:
            resource["ciRunId"] = self.ci_run_id
        if self.pr_number is not None:
            resource["prNumber"] = self.pr_number
        return resource


def resolve_run_context(env: Optional[Mapping[str, str]] = None) -> RunContext:
    env = os.environ if env is None else env
    on_github = env.get("GITHUB_ACTIONS") == "true"

    if on_github:
        event = env.get("GITHUB_EVENT_NAME")
        if event == "pull_request":
            trigger = "pull_request"
        elif event == "schedule":
            trigger = "schedule"
        else:
            trigger = "push"
    else:
        trigger = "manual"

    return RunContext(
        project=_pick(env.get("FLAKEMETRY_PROJECT")) or "local/project",
        commit_sha=_commit(
            _pick(env.get("GITHUB_SHA")), _pick(env.get("FLAKEMETRY_COMMIT_SHA"))
        ),
        branch=_pick(env.get("GITHUB_REF_NAME")) or _pick(env.get("FLAKEMETRY_BRANCH")) or "local",
        ci_provider="github_actions" if on_github else "local",
        trigger=trigger,
        ci_run_id=_pick(env.get("GITHUB_RUN_ID")),
        pr_number=_pr_number(_pick(env.get("GITHUB_REF"))),
        variant=_pick(env.get("FLAKEMETRY_VARIANT")),
    )


def build_idempotency_key(
    context: RunContext, env: Optional[Mapping[str, str]] = None
) -> str:
    env = os.environ if env is None else env

    explicit = _pick(env.get("FLAKEMETRY_IDEMPOTENCY_KEY"))
    if explicit:
        return fit_idempotency_key(explicit)

    if context.ci_run_id:
        attempt = env.get("GITHUB_RUN_ATTEMPT") or "1"
        shard = _pick(env.get("FLAKEMETRY_SHARD_INDEX"))
        suffix = f"-{shard}" if shard else ""
        variant = f"-{_VARIANT_UNSAFE.sub('-', context.variant)[:40]}" if context.variant else ""
        return fit_idempotency_key(
            f"{context.ci_provider}-{context.ci_run_id}-{attempt}{suffix}{variant}"
        )

    # The contract requires at least eight characters, which a bare commit sha
    # prefix would not always satisfy.
    return f"pytest-{context.commit_sha}-{os.getpid()}"


def scope_key_to_content(
    key: str, executions: List[Dict[str, Any]], env: Optional[Mapping[str, str]] = None
) -> str:
    """Keep two jobs of one CI run apart, and one run sent twice together."""
    env = os.environ if env is None else env
    if _pick(env.get("FLAKEMETRY_IDEMPOTENCY_KEY")):
        return key
    content = sorted(
        json.dumps(
            [
                execution["filePath"],
                execution["suite"],
                execution["title"],
                execution.get("params"),
                execution["status"],
                execution["attempt"],
                execution["startedAt"],
                execution["durationMs"],
            ],
            sort_keys=True,
        )
        for execution in executions
    )
    digest = hashlib.sha256("\n".join(content).encode("utf-8")).hexdigest()
    room = MAX_KEY_LENGTH - CONTENT_DIGEST_LENGTH - 1
    return f"{key[:room]}-{digest[:CONTENT_DIGEST_LENGTH]}"
