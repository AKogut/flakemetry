"""How a run over the limits of one request is cut."""

from __future__ import annotations

from typing import Any, Dict, List

from pytest_flakemetry.parts import encode, fit_executions, split_batch

RETRY_OF_FIRST = [
    {"title": "pays", "status": "fail"},
    {"title": "fine", "status": "pass"},
    {"title": "pays", "status": "flaky", "attempt": 2, "retryOfIndex": 0},
]


def make_batch(executions: List[Dict[str, Any]], status: str = "failed") -> Dict[str, Any]:
    return {
        "idempotencyKey": "pytest-abc1234-1",
        "resource": {"ciProvider": "local"},
        "run": {"status": status},
        "executions": executions,
    }


def with_statuses(*statuses: str) -> List[Dict[str, Any]]:
    return [{"title": f"test {index}", "status": status} for index, status in enumerate(statuses)]


def titles(part: Dict[str, Any]) -> List[str]:
    return [execution["title"] for execution in part["executions"]]


def test_a_run_within_the_limit_is_sent_as_it_is() -> None:
    batch = make_batch(with_statuses("pass", "fail"))
    assert split_batch(batch, limit=2) == [batch]


def test_a_run_over_the_limit_is_sent_in_parts_of_one_ci_run() -> None:
    parts = split_batch(make_batch(with_statuses("pass", "pass", "fail")), limit=2)

    assert [part["idempotencyKey"] for part in parts] == [
        "pytest-abc1234-1-part1",
        "pytest-abc1234-1-part2",
    ]
    assert {part["resource"]["ciRunId"] for part in parts} == {"pytest-abc1234-1"}
    assert [part["run"]["status"] for part in parts] == ["passed", "failed"]
    assert [len(part["executions"]) for part in parts] == [2, 1]


def test_the_parts_of_a_ci_run_keep_its_id() -> None:
    batch = make_batch(with_statuses("pass", "pass"))
    batch["resource"]["ciRunId"] = "555"
    assert {part["resource"]["ciRunId"] for part in split_batch(batch, limit=1)} == {"555"}


def test_the_attempts_of_a_test_stay_in_one_part_and_know_the_first() -> None:
    batch = make_batch([*with_statuses("pass"), *RETRY_OF_FIRST])
    batch["executions"][3] = {**batch["executions"][3], "retryOfIndex": 1}
    parts = split_batch(batch, limit=2)

    assert [titles(part) for part in parts] == [["test 0"], ["pays", "pays"], ["fine"]]
    assert [execution.get("retryOfIndex") for execution in parts[1]["executions"]] == [None, 0]


def test_attempts_apart_from_each_other_keep_their_order_in_a_part() -> None:
    parts = split_batch(make_batch([*RETRY_OF_FIRST, *with_statuses("fail")]), limit=3)

    assert [titles(part) for part in parts] == [["pays", "fine", "pays"], ["test 0"]]
    assert parts[0]["executions"] == RETRY_OF_FIRST


def test_a_part_whose_failures_passed_on_a_retry_is_passed() -> None:
    parts = split_batch(make_batch([*RETRY_OF_FIRST, *with_statuses("fail")]), limit=3)

    assert [part["run"]["status"] for part in parts] == ["passed", "failed"]


def test_every_part_is_failed_when_no_test_says_why() -> None:
    parts = split_batch(make_batch([*RETRY_OF_FIRST, *with_statuses("pass")]), limit=3)

    assert [part["run"]["status"] for part in parts] == ["failed", "failed"]


def test_the_errors_of_a_test_are_cut_until_its_attempts_fit() -> None:
    executions = [
        {"title": "large", "status": "fail", "error": {"message": "m", "stack": "x" * 90_000}},
        {"title": "small", "status": "fail", "error": {"message": "m", "stack": "x" * 20_000}},
        *(
            {
                "title": "large",
                "status": "fail",
                "retryOfIndex": 0,
                "error": {"message": "m", "stack": "x" * 90_000},
            }
            for _ in range(4)
        ),
    ]
    fitted, errors, tests = fit_executions(executions, max_bytes=100_000)

    assert (errors, tests) == (5, 1)
    assert [len(execution["error"]["stack"]) for execution in fitted] == [
        10_000,
        20_000,
        *[10_000] * 4,
    ]
    large = [execution for execution in fitted if execution["title"] == "large"]
    assert len(encode(large)) <= 100_000
