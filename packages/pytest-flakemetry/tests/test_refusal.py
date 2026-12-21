from __future__ import annotations

import json
import time
from typing import Any, Callable

import pytest

pytest_plugins = ["pytester"]

TOKEN = "fmk_" + "0123456789abcdef" * 3
ISSUE = {"path": "executions.0.durationMs", "message": "a duration can be\nat most 24 days"}


def answer(status: int, body: bytes) -> Callable[[Any], None]:
    def send(handler: Any) -> None:
        handler.send_response(status)
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        handler.wfile.write(body)

    return send


def endless(piece: bytes, pause: float) -> Callable[[Any], None]:
    def send(handler: Any) -> None:
        handler.send_response(400)
        handler.end_headers()
        try:
            while True:
                handler.wfile.write(piece)
                time.sleep(pause)
        except OSError:
            handler.close_connection = True

    return send


@pytest.fixture
def line(pytester, run, server) -> Callable[..., str]:
    def upload(refuse: Callable[[Any], None], token: str = TOKEN) -> str:
        pytester.makepyfile("def test_ok(): pass")
        server.refuse = refuse
        result = run(*server.arguments[:3], token)
        result.assert_outcomes(passed=1)
        assert result.ret == 0
        [printed] = [text for text in result.errlines if text.startswith("flakemetry: ")]
        assert [text for text in result.errlines if text.strip()] == [printed]
        return printed

    return upload


@pytest.mark.parametrize(
    ("status", "body", "says"),
    [
        (
            400,
            {"error": "invalid_payload", "issues": [ISSUE, ISSUE]},
            "400: invalid_payload: executions.0.durationMs: a duration can be at most 24 days, "
            "and 1 more",
        ),
        (401, {"error": "unauthorized", "message": "no token"}, "401: unauthorized: no token"),
        (400, {"error": "x" * 5000}, "400: " + "x" * 295),
        (413, {"error": {"a": 1}, "message": 7, "issues": [None]}, "413"),
        (413, {"issues": {"0": ISSUE}}, "413"),
        (413, [1], "413"),
        (413, None, "413"),
    ],
)
def test_the_line_has_the_error_and_the_first_issue(line, status, body, says) -> None:
    printed = line(answer(status, json.dumps(body).encode()))

    assert printed == f"flakemetry: upload rejected ({says})"


@pytest.mark.parametrize("body", [b"<html>\n<h1>Bad Gateway</h1></html>", b"", b'{"error":"inv', b"\xff"])
def test_a_body_that_is_not_json_leaves_the_status(line, body: bytes) -> None:
    assert line(answer(502, body)) == "flakemetry: upload rejected (502)"


@pytest.mark.parametrize(
    ("piece", "pause"),
    [(b" ", 0.05), (b"x" * 1024 * 1024, 0), (b"", 0.2)],
    ids=["a slow trickle", "a flood", "silence"],
)
def test_a_body_that_never_ends_does_not_hold_the_run(line, piece: bytes, pause: float) -> None:
    started = time.monotonic()

    assert line(endless(piece, pause)) == "flakemetry: upload rejected (400)"
    assert time.monotonic() - started < 12


@pytest.mark.parametrize(
    "body",
    [
        {"message": f"no project for Bearer {TOKEN}"},
        {"issues": [{"path": TOKEN, "message": "wrong"}]},
        {"error": f"token {TOKEN[:20]}..."},
    ],
)
def test_the_token_is_not_printed_when_the_server_repeats_it(line, body) -> None:
    printed = line(answer(401, json.dumps(body).encode()))

    assert "***" in printed
    assert TOKEN[:8] not in printed


def test_a_token_that_cannot_be_a_header_is_not_printed(line) -> None:
    printed = line(answer(401, b"{}"), "my-own\nsecret")

    assert "***" in printed
    assert "my-own" not in printed
    assert "secret" not in printed
