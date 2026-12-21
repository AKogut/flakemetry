"""The message says what went wrong, not where, whatever pytest was asked to print."""

from __future__ import annotations

import re
from typing import Any, Dict

import pytest

from pytest_flakemetry.failure import MAX_MESSAGE_LENGTH, failure_from_text

pytest_plugins = ["pytester"]

SUITE = """
    import pytest

    def test_text(): assert False, "refused"

    def test_values():
        total = 3
        assert total == 4, "wrong total"

    def test_lists(): assert [1, 2] == [1, 3]

    def test_raises(): raise ValueError("line one\\nline two")

    def test_chain():
        try:
            {}["price"]
        except KeyError as error:
            raise RuntimeError("no price") from error

    def test_syntax(): compile("def x(: pass", "made.py", "exec")

    @pytest.fixture
    def database(): raise ConnectionError("database is down")

    def test_setup(database): pass

    @pytest.fixture
    def connection():
        yield
        raise OSError("still open")

    def test_teardown(connection): pass

    def test_call_and_teardown(connection): assert 1 == 2

    def test_no_fixture(missing): pass

    @pytest.mark.xfail(strict=True, reason="known")
    def test_strict(): pass
"""

ERRORS = {
    "test_text": ("AssertionError", "AssertionError: refused assert False"),
    "test_values": ("AssertionError", "AssertionError: wrong total assert 3 == 4"),
    "test_raises": ("ValueError", "ValueError: line one line two"),
    "test_chain": ("RuntimeError", "RuntimeError: no price"),
    "test_syntax": ("SyntaxError", "SyntaxError: invalid syntax"),
    "test_setup": ("ConnectionError", "ConnectionError: database is down"),
    "test_teardown": ("OSError", "OSError: still open"),
    "test_call_and_teardown": ("AssertionError", "assert 1 == 2"),
    "test_no_fixture": ("FixtureLookupError", "fixture 'missing' not found"),
    "test_strict": (None, "[XPASS(strict)] known"),
}


def errors(batch: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    return {execution["title"]: execution["error"] for execution in batch["executions"]}


@pytest.mark.parametrize("style", ["auto", "long", "short", "line", "native", "no"])
@pytest.mark.parametrize("workers", ["one-process", "two-workers"])
def test_the_message_is_the_same_in_every_style(pytester, run, batch, style, workers) -> None:
    pytester.makepyfile(SUITE)
    run(f"--tb={style}", "--color=yes", *(["-n", "2"] if workers == "two-workers" else []))

    found = errors(batch())
    lists = found.pop("test_lists")
    assert lists["type"] == "AssertionError"
    assert lists["message"].startswith("assert [1, 2] == [1, 3] At index 1 diff: 2 != 3")
    assert {name: (error["type"], error["message"]) for name, error in found.items()} == ERRORS
    texts = [error[key] or "" for error in [lists, *found.values()] for key in error]
    assert not any("\x1b" in text for text in texts)


def test_the_stack_keeps_the_whole_text(pytester, run, batch) -> None:
    pytester.makepyfile(test_cart=SUITE)
    run()

    stack = errors(batch())["test_raises"]["stack"]
    assert "ValueError: line one\nE" in stack
    assert re.search(r"test_cart\.py:\d+: ValueError", stack)


def test_an_edit_above_a_test_does_not_change_its_message(pytester, run, batch) -> None:
    pytester.makepyfile(test_cart="def test_pays(): assert False, 'refused'")
    run()
    before = errors(batch())["test_pays"]["message"]
    pytester.makepyfile(test_cart="import os\n\n\ndef test_pays(): assert False, 'refused'")
    run()

    assert errors(batch())["test_pays"]["message"] == before


def test_a_long_message_is_cut_and_stays_whole_in_the_stack(pytester, run, batch) -> None:
    pytester.makepyfile("def test_long(): raise ValueError('x' * 5000)")
    run()

    error = errors(batch())["test_long"]
    assert error["message"] == f"ValueError: {'x' * 5000}"[:MAX_MESSAGE_LENGTH]
    assert "x" * 5000 in error["stack"]


def test_a_failed_subtest_gives_its_message_and_not_a_count(pytester, run, batch) -> None:
    if pytest.version_tuple < (9, 0):
        pytest.importorskip("pytest_subtests")
    pytester.makepyfile(
        """
        import time

        def test_cases(subtests):
            for number in range(3):
                with subtests.test(number=number):
                    time.sleep(0.1)
                    assert number != 1, "not one"
        """
    )
    run()

    [execution] = batch()["executions"]
    assert execution["status"] == "fail"
    assert execution["error"]["message"] == "AssertionError: not one assert 1 != 1"
    assert 300 <= execution["durationMs"] < 590


def test_a_skipped_subtest_does_not_skip_the_test(pytester, run, batch) -> None:
    if pytest.version_tuple < (9, 0):
        pytest.importorskip("pytest_subtests")
    pytester.makepyfile(
        """
        import pytest

        def test_cases(subtests):
            with subtests.test("first"):
                pytest.skip("not here")
        """
    )
    run()

    assert [execution["status"] for execution in batch()["executions"]] == ["pass"]


def test_a_doctest_says_the_example_and_the_values(pytester, run, batch) -> None:
    pytester.makepyfile(
        cart='''
        def add(first, second):
            """Adds.

            >>> add(1, 1)
            3
            """
            return first + second

        def divide():
            """
            >>> 1 / 0
            """
        '''
    )
    run("--doctest-modules")

    found = errors(batch())
    assert found["cart.add"]["message"] == ">>> add(1, 1) Expected: 3 Got: 2"
    assert found["cart.divide"]["message"] == "ZeroDivisionError: division by zero"


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("worker 'gw0' crashed while running 'a.py::test'", "worker 'gw0' crashed while running"),
        ("cannot reach localhost:5432: refused", "cannot reach localhost:5432: refused"),
        ("", "test failed"),
        (" \n ", "test failed"),
        (
            "a.py:3: in test\n    call()\nE   KeyError: 'a'\nE   note\n\na.py:3: KeyError",
            "KeyError",
        ),
        ("E   ValueError: first\n\nDuring\n\nE   TypeError: second", "TypeError: second"),
    ],
)
def test_a_plain_text_is_read_without_its_place(text: str, message: str) -> None:
    failure = failure_from_text(text, "test failed")

    assert failure.message.startswith(message)
    assert ".py:3" not in failure.message
