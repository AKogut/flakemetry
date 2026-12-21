"""Run context resolution, mirroring the JavaScript SDK so a Python run lands
with the same shape as one reported by the Playwright, Vitest or Jest reporters."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Mapping, Optional

CONTRACT_VERSION = "0.1.0"

MIN_KEY_LENGTH = 8
MAX_KEY_LENGTH = 128
UNKNOWN_COMMIT = "0000000"
CONTENT_DIGEST_LENGTH = 12
MAX_VARIANT_LENGTH = 100
MAX_STORED_INTEGER = 2**31 - 1

_COMMIT_SHA = re.compile(r"[0-9a-fA-F]{7,40}")
_PR_REF = re.compile(r"refs/pull/(\d+)/")
_PR_URL = re.compile(r"/(\d+)/?$")
_NUMBER = re.compile(r"[0-9]{1,10}")
_VARIANT_UNSAFE = re.compile(r"[^\w.-]+")


def _pick(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    trimmed = value.strip()
    return trimmed or None


def _number(value: Optional[str]) -> Optional[int]:
    text = _pick(value)
    if text is None or not _NUMBER.fullmatch(text):
        return None
    number = int(text)
    return number if number <= MAX_STORED_INTEGER else None


def _positive(value: Optional[str]) -> Optional[int]:
    return _number(value) or None


def _number_in(pattern: re.Pattern[str], text: Optional[str]) -> Optional[int]:
    match = pattern.search(text or "")
    return _positive(match.group(1)) if match else None


@dataclass(frozen=True)
class Shard:
    index: int
    total: int


def shard_of(index: Optional[int], total: Optional[int]) -> Optional[Shard]:
    if index is None or total is None or total < 2 or not 1 <= index <= total:
        return None
    return Shard(index, total)


@dataclass(frozen=True)
class CiRun:
    provider: str
    trigger: str
    commit_sha: Optional[str] = None
    branch: Optional[str] = None
    run_id: Optional[str] = None
    attempt: Optional[str] = None
    pr_number: Optional[int] = None
    shard: Optional[Shard] = None


OUTSIDE_CI = CiRun(provider="local", trigger="manual")


def _trigger(event: Optional[str], pull_request: str) -> str:
    return {pull_request: "pull_request", "schedule": "schedule"}.get(event or "", "push")


def _github_actions(env: Mapping[str, str]) -> Optional[CiRun]:
    if env.get("GITHUB_ACTIONS") != "true":
        return None
    return CiRun(
        provider="github_actions",
        trigger=_trigger(env.get("GITHUB_EVENT_NAME"), "pull_request"),
        commit_sha=_pick(env.get("GITHUB_SHA")),
        branch=_pick(env.get("GITHUB_REF_NAME")),
        run_id=_pick(env.get("GITHUB_RUN_ID")),
        attempt=_pick(env.get("GITHUB_RUN_ATTEMPT")),
        pr_number=_number_in(_PR_REF, env.get("GITHUB_REF")),
    )


def _gitlab_ci(env: Mapping[str, str]) -> Optional[CiRun]:
    if env.get("GITLAB_CI") != "true":
        return None
    return CiRun(
        provider="gitlab_ci",
        trigger=_trigger(env.get("CI_PIPELINE_SOURCE"), "merge_request_event"),
        commit_sha=_pick(env.get("CI_COMMIT_SHA")),
        branch=_pick(env.get("CI_COMMIT_REF_NAME")),
        run_id=_pick(env.get("CI_PIPELINE_ID")),
        attempt=_pick(env.get("CI_JOB_ID")),
        pr_number=_positive(env.get("CI_MERGE_REQUEST_IID")),
        shard=shard_of(_number(env.get("CI_NODE_INDEX")), _number(env.get("CI_NODE_TOTAL"))),
    )


def _circleci(env: Mapping[str, str]) -> Optional[CiRun]:
    if env.get("CIRCLECI") != "true":
        return None
    pull_request = _pick(env.get("CIRCLE_PULL_REQUEST"))
    container = _number(env.get("CIRCLE_NODE_INDEX"))
    return CiRun(
        provider="circleci",
        trigger="pull_request" if pull_request else "push",
        commit_sha=_pick(env.get("CIRCLE_SHA1")),
        branch=_pick(env.get("CIRCLE_BRANCH")),
        run_id=_pick(env.get("CIRCLE_WORKFLOW_ID")) or _pick(env.get("CIRCLE_BUILD_NUM")),
        attempt=_pick(env.get("CIRCLE_BUILD_NUM")),
        pr_number=_number_in(_PR_URL, pull_request),
        shard=shard_of(
            None if container is None else container + 1, _number(env.get("CIRCLE_NODE_TOTAL"))
        ),
    )


def _jenkins(env: Mapping[str, str]) -> Optional[CiRun]:
    if not _pick(env.get("JENKINS_URL")):
        return None
    change = _pick(env.get("CHANGE_ID"))
    return CiRun(
        provider="jenkins",
        trigger="pull_request" if change else "push",
        commit_sha=_pick(env.get("GIT_COMMIT")),
        branch=_pick(env.get("BRANCH_NAME")) or _pick(env.get("GIT_BRANCH")),
        run_id=_pick(env.get("BUILD_ID")) or _pick(env.get("BUILD_NUMBER")),
        attempt=_pick(env.get("BUILD_NUMBER")),
        pr_number=_positive(change),
    )


DETECTORS: List[Callable[[Mapping[str, str]], Optional[CiRun]]] = [
    _github_actions,
    _gitlab_ci,
    _circleci,
    _jenkins,
]


def detect_ci(env: Mapping[str, str]) -> CiRun:
    return next(filter(None, (detect(env) for detect in DETECTORS)), OUTSIDE_CI)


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
    shard: Optional[Shard] = None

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
        if self.shard:
            resource["shardIndex"] = self.shard.index
            resource["shardTotal"] = self.shard.total
        if self.variant:
            resource["variant"] = self.variant[:MAX_VARIANT_LENGTH]
        return resource


def resolve_run_context(
    env: Optional[Mapping[str, str]] = None, shard: Optional[Shard] = None
) -> RunContext:
    env = os.environ if env is None else env
    ci = detect_ci(env)
    set_by_hand = shard_of(
        _number(env.get("FLAKEMETRY_SHARD_INDEX")), _number(env.get("FLAKEMETRY_SHARD_TOTAL"))
    )
    return RunContext(
        project=_pick(env.get("FLAKEMETRY_PROJECT")) or "local/project",
        commit_sha=_commit(ci.commit_sha, _pick(env.get("FLAKEMETRY_COMMIT_SHA"))),
        branch=ci.branch or _pick(env.get("FLAKEMETRY_BRANCH")) or "local",
        ci_provider=ci.provider,
        trigger=ci.trigger,
        ci_run_id=ci.run_id,
        pr_number=ci.pr_number,
        variant=_pick(env.get("FLAKEMETRY_VARIANT")),
        shard=shard or set_by_hand or ci.shard,
    )


def build_idempotency_key(
    context: RunContext, env: Optional[Mapping[str, str]] = None
) -> str:
    env = os.environ if env is None else env

    explicit = _pick(env.get("FLAKEMETRY_IDEMPOTENCY_KEY"))
    if explicit:
        return fit_idempotency_key(explicit)

    if context.ci_run_id:
        attempt = detect_ci(env).attempt or "1"
        shard = context.shard.index if context.shard else _pick(env.get("FLAKEMETRY_SHARD_INDEX"))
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
    if not executions:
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
