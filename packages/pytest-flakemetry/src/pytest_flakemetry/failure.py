"""Says why a test failed, from what pytest keeps about it."""

from __future__ import annotations

import re
from itertools import dropwhile, groupby
from textwrap import dedent
from typing import Any, List, NamedTuple, Optional

MAX_MESSAGE_LENGTH = 1000
TRACEBACK = "Traceback (most recent call last):"

_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_MARKED_LINE = re.compile(r"E( {3}|$)")
_PLACE_IN_PYTHON = re.compile(r'\s*File ".*", line \d+')
_PLACE_IN_PYTEST = re.compile(r".+:\d+: [A-Za-z_]\w*")
_LINE_NUMBER = re.compile(r"^\d{3,} ")
_DOCTEST_EXAMPLE = re.compile(r"\d{3,} +>>> ")


class Failure(NamedTuple):
    message: str
    stack: Optional[str] = None
    type: Optional[str] = None


def _indent_of(line: str) -> int:
    return len(line) - len(line.lstrip())


def _after_last_place(lines: List[str]) -> List[str]:
    places = [number for number, line in enumerate(lines) if _PLACE_IN_PYTHON.match(line)]
    if not places:
        return lines
    place = _indent_of(lines[places[-1]])
    after = lines[places[-1] + 1 :]
    return list(dropwhile(lambda line: not line or _indent_of(line) >= place, after)) or lines


def _marked_by_pytest(lines: List[str]) -> List[str]:
    blocks = [
        [line[1:] for line in block]
        for is_marked, block in groupby(lines, lambda line: bool(_MARKED_LINE.match(line)))
        if is_marked
    ]
    return dedent("\n".join(blocks[-1])).split("\n") if blocks else []


def _failed_example(lines: List[str]) -> List[str]:
    examples = [number for number, line in enumerate(lines) if _DOCTEST_EXAMPLE.match(line)]
    if not examples:
        return lines
    return [_LINE_NUMBER.sub("", line) for line in lines[examples[-1] :]]


def _without_source(lines: List[str]) -> List[str]:
    return _after_last_place(lines) if _PLACE_IN_PYTHON.match(lines[0]) else lines


def _lines_of_message(text: str) -> List[str]:
    lines = text.splitlines()
    marked = _marked_by_pytest(lines)
    if marked:
        return _without_source(marked)
    if TRACEBACK in text:
        lines = _after_last_place(lines)
    lines = _failed_example(lines)
    return [line for line in lines if not _PLACE_IN_PYTEST.fullmatch(line)] or lines


def _on_one_line(lines: List[str], fallback: str) -> str:
    words = " ".join(line.strip() for line in lines if line.strip())
    return words[:MAX_MESSAGE_LENGTH] or fallback


def failure_from_text(text: str, fallback: str, error_type: Optional[str] = None) -> Failure:
    stack = _ANSI.sub("", text)
    return Failure(_on_one_line(_lines_of_message(stack), fallback), stack, error_type)


def failure_of(report: Any, fallback: str) -> Failure:
    error_type = getattr(report, "flakemetry_error_type", None)
    if report.longrepr is None:
        return Failure(fallback, None, error_type)
    failure = failure_from_text(str(report.longrepr), fallback, error_type)
    crash = getattr(report.longrepr, "reprcrash", None)
    lines = _ANSI.sub("", crash.message).splitlines() if crash else []
    if not lines:
        return failure
    return failure._replace(message=_on_one_line(_without_source(lines), fallback))
