from __future__ import annotations

from typing import Any, Dict, Optional, Tuple

import pytest

from pytest_flakemetry.context import Shard, build_idempotency_key, resolve_run_context

SHA = "abc1234def5678900000000000000000000000ab"

GITHUB = {
    "GITHUB_ACTIONS": "true",
    "GITHUB_SHA": "abc1234def",
    "GITHUB_REF_NAME": "feature/login",
    "GITHUB_RUN_ID": "555",
    "GITHUB_EVENT_NAME": "pull_request",
    "GITHUB_REF": "refs/pull/42/merge",
}


GITLAB = {
    "GITLAB_CI": "true",
    "CI_COMMIT_SHA": SHA,
    "CI_COMMIT_REF_NAME": "feature/login",
    "CI_PIPELINE_ID": "900",
    "CI_JOB_ID": "31",
    "CI_MERGE_REQUEST_IID": "42",
    "CI_PIPELINE_SOURCE": "merge_request_event",
    "CI_NODE_INDEX": "2",
    "CI_NODE_TOTAL": "3",
}

CIRCLE = {
    "CIRCLECI": "true",
    "CIRCLE_SHA1": SHA,
    "CIRCLE_BRANCH": "feature/login",
    "CIRCLE_WORKFLOW_ID": "9f1c-77",
    "CIRCLE_BUILD_NUM": "31",
    "CIRCLE_PULL_REQUEST": "https://github.com/acme/shop/pull/42",
    "CIRCLE_NODE_INDEX": "0",
    "CIRCLE_NODE_TOTAL": "3",
}

JENKINS = {
    "JENKINS_URL": "https://ci.example.com/",
    "GIT_COMMIT": SHA,
    "GIT_BRANCH": "origin/feature/login",
    "BRANCH_NAME": "PR-42",
    "BUILD_ID": "900",
    "BUILD_NUMBER": "31",
    "CHANGE_ID": "42",
}


@pytest.mark.parametrize(
    ("env", "resource", "key"),
    [
        (
            GITLAB,
            {
                "ciProvider": "gitlab_ci",
                "branch": "feature/login",
                "ciRunId": "900",
                "shardIndex": 2,
                "shardTotal": 3,
            },
            "gitlab_ci-900-31-2",
        ),
        (
            CIRCLE,
            {
                "ciProvider": "circleci",
                "branch": "feature/login",
                "ciRunId": "9f1c-77",
                "shardIndex": 1,
                "shardTotal": 3,
            },
            "circleci-9f1c-77-31-1",
        ),
        (
            JENKINS,
            {"ciProvider": "jenkins", "branch": "PR-42", "ciRunId": "900"},
            "jenkins-900-31",
        ),
    ],
    ids=["gitlab", "circleci", "jenkins"],
)
def test_reads_the_pull_request_run_of_a_ci(
    env: Dict[str, str], resource: Dict[str, Any], key: str
) -> None:
    context = resolve_run_context(env)

    assert context.to_resource() == {
        **resource,
        "commitSha": SHA,
        "prNumber": 42,
        "trigger": "pull_request",
    }
    assert build_idempotency_key(context, env) == key


@pytest.mark.parametrize(
    ("env", "trigger"),
    [
        ({"GITHUB_ACTIONS": "true", "GITHUB_EVENT_NAME": "schedule"}, "schedule"),
        ({"GITHUB_ACTIONS": "true", "GITHUB_EVENT_NAME": "workflow_dispatch"}, "push"),
        ({"GITLAB_CI": "true", "CI_PIPELINE_SOURCE": "schedule"}, "schedule"),
        ({"GITLAB_CI": "true", "CI_PIPELINE_SOURCE": "web"}, "push"),
        ({"CIRCLECI": "true"}, "push"),
        ({"JENKINS_URL": "https://ci.example.com/"}, "push"),
        ({"GITHUB_SHA": SHA}, "manual"),
    ],
)
def test_a_run_without_a_pull_request_says_what_started_it(
    env: Dict[str, str], trigger: str
) -> None:
    context = resolve_run_context(env)

    assert context.trigger == trigger
    assert context.pr_number is None


def test_the_branch_of_a_plain_jenkins_job_is_the_one_git_names() -> None:
    env = {name: value for name, value in JENKINS.items() if name != "BRANCH_NAME"}
    assert resolve_run_context(env).branch == "origin/feature/login"


@pytest.mark.parametrize("env", [GITHUB, GITLAB, CIRCLE, JENKINS])
def test_the_ci_wins_over_the_variables_that_fill_in_for_it(env: Dict[str, str]) -> None:
    by_hand = {"FLAKEMETRY_COMMIT_SHA": "deadbeef", "FLAKEMETRY_BRANCH": "release"}

    assert resolve_run_context({**env, **by_hand}) == resolve_run_context(env)


def test_the_variables_fill_in_what_the_ci_does_not_say() -> None:
    context = resolve_run_context(
        {
            "GITLAB_CI": "true",
            "FLAKEMETRY_COMMIT_SHA": "deadbeef",
            "FLAKEMETRY_BRANCH": "release",
        }
    )

    assert (context.commit_sha, context.branch) == ("deadbeef", "release")


@pytest.mark.parametrize(
    ("runner", "by_hand", "ci", "shard"),
    [
        (Shard(4, 4), ("2", "3"), ("1", "2"), Shard(4, 4)),
        (None, ("2", "3"), ("1", "2"), Shard(2, 3)),
        (None, ("2", None), ("1", "2"), Shard(1, 2)),
        (None, ("4", "3"), ("1", "2"), Shard(1, 2)),
        (None, ("1", "1"), ("1", "1"), None),
        (None, ("0", "3"), ("three", "3"), None),
        (None, (None, None), (None, None), None),
    ],
)
def test_the_shard_comes_from_the_runner_then_by_hand_then_from_the_ci(
    runner: Optional[Shard],
    by_hand: Tuple[Optional[str], Optional[str]],
    ci: Tuple[Optional[str], Optional[str]],
    shard: Optional[Shard],
) -> None:
    names = [
        "FLAKEMETRY_SHARD_INDEX",
        "FLAKEMETRY_SHARD_TOTAL",
        "CI_NODE_INDEX",
        "CI_NODE_TOTAL",
    ]
    env = {name: value for name, value in zip(names, [*by_hand, *ci]) if value is not None}

    assert resolve_run_context({"GITLAB_CI": "true", **env}, runner).shard == shard


def test_reads_github_actions_context() -> None:
    context = resolve_run_context(GITHUB)

    assert context.ci_provider == "github_actions"
    assert context.trigger == "pull_request"
    assert context.commit_sha == "abc1234def"
    assert context.branch == "feature/login"
    assert context.pr_number == 42
    assert context.to_resource()["ciRunId"] == "555"


def test_falls_back_to_local_defaults_off_ci() -> None:
    context = resolve_run_context({})

    assert context.ci_provider == "local"
    assert context.trigger == "manual"
    assert context.branch == "local"
    # The contract requires a 7-40 character commit sha, so the fallback is padded.
    assert len(context.commit_sha) >= 7
    assert "prNumber" not in context.to_resource()


def test_explicit_overrides_win_over_defaults() -> None:
    context = resolve_run_context(
        {"FLAKEMETRY_COMMIT_SHA": "deadbeef", "FLAKEMETRY_BRANCH": "release"}
    )

    assert context.commit_sha == "deadbeef"
    assert context.branch == "release"


def test_idempotency_key_is_stable_per_ci_run_and_long_enough() -> None:
    context = resolve_run_context(GITHUB)
    key = build_idempotency_key(context, {**GITHUB, "GITHUB_RUN_ATTEMPT": "2"})

    assert key == "github_actions-555-2"
    assert build_idempotency_key(context, GITHUB) == "github_actions-555-1"

    explicit = build_idempotency_key(context, {"FLAKEMETRY_IDEMPOTENCY_KEY": "chosen-by-hand"})
    assert explicit == "chosen-by-hand"

    # Off CI there is no run id, but the key must still satisfy the contract minimum.
    local = resolve_run_context({})
    assert len(build_idempotency_key(local, {})) >= 8


def test_a_variant_is_read_from_the_environment_and_kept_in_the_key() -> None:
    env = {**GITHUB, "FLAKEMETRY_VARIANT": "py 3.12"}
    context = resolve_run_context(env)

    assert context.variant == "py 3.12"
    assert context.to_resource()["variant"] == "py 3.12"
    assert build_idempotency_key(context, env) == "github_actions-555-1-py-3.12"


def test_shards_get_distinct_keys() -> None:
    context = resolve_run_context(GITHUB)
    first = build_idempotency_key(context, {**GITHUB, "FLAKEMETRY_SHARD_INDEX": "1"})
    second = build_idempotency_key(context, {**GITHUB, "FLAKEMETRY_SHARD_INDEX": "2"})

    assert (first, second) == ("github_actions-555-1-1", "github_actions-555-1-2")


def test_a_commit_that_is_not_a_sha_is_left_out_and_said_so(capsys) -> None:
    context = resolve_run_context({"FLAKEMETRY_COMMIT_SHA": "v1.2.3"})

    assert context.commit_sha == "0000000"
    assert capsys.readouterr().err == (
        'flakemetry: the commit was left out of the run ("v1.2.3" is not a commit SHA)\n'
    )


def test_an_explicit_key_is_brought_within_the_length_the_server_takes() -> None:
    context = resolve_run_context({})

    short = build_idempotency_key(context, {"FLAKEMETRY_IDEMPOTENCY_KEY": "run-1"})
    long = build_idempotency_key(context, {"FLAKEMETRY_IDEMPOTENCY_KEY": "x" * 200})

    assert short == "run-1-4e65d3fbe8ad"
    assert len(long) == 128
