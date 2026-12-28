from __future__ import annotations

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, Iterator, List, Tuple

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


def endless(piece: bytes, pause: float, status: int) -> Callable[[Any], None]:
    def send(handler: Any) -> None:
        handler.send_response(status)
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
@pytest.mark.parametrize(
    ("status", "says"),
    [(400, "400"), (202, "202: no acknowledgement from a Flakemetry server")],
)
def test_a_body_that_never_ends_does_not_hold_the_run(
    line, piece: bytes, pause: float, status: int, says: str
) -> None:
    started = time.monotonic()

    assert line(endless(piece, pause, status)) == f"flakemetry: upload rejected ({says})"
    assert time.monotonic() - started < 12


@pytest.fixture
def elsewhere() -> Iterator[Tuple[str, List[Dict[str, str]]]]:
    requests: List[Dict[str, str]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            requests.append(dict(self.headers))
            answer(200, b'{"receiptId": "job", "acceptedExecutions": 1}')(self)

        do_POST = do_GET

        def log_message(self, *_: object) -> None:
            pass

    http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=http.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{http.server_address[1]}/login", requests
    http.shutdown()
    http.server_close()


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_a_redirect_is_refused_and_the_token_stays_here(line, elsewhere, status: int) -> None:
    address, requests = elsewhere

    def redirect(handler: Any) -> None:
        handler.send_response(status)
        handler.send_header("Location", f"{address}?state=private")
        handler.send_header("Content-Length", "0")
        handler.end_headers()

    printed = line(redirect)

    assert requests == []
    assert printed == f"flakemetry: upload rejected ({status}: redirects to {address})"


@pytest.mark.parametrize(
    "body",
    [b"<html>Sign in</html>", b"", b"{}", b"[]", b"null", b'{"receiptId": ""}', b'{"rece', b"\xff"],
)
def test_a_success_without_the_acknowledgement_is_not_a_delivery(line, body: bytes) -> None:
    printed = line(answer(200, body))

    assert printed == (
        "flakemetry: upload rejected (200: no acknowledgement from a Flakemetry server)"
    )


@pytest.mark.parametrize(
    "acknowledgement",
    [
        {"receiptId": "job", "acceptedExecutions": 1},
        {"receiptId": "job", "acceptedExecutions": 1, "deduplicated": False, "later": [1]},
    ],
    ids=["an older server", "a later server"],
)
def test_an_acknowledged_upload_prints_nothing(pytester, run, server, acknowledgement) -> None:
    pytester.makepyfile("def test_ok(): pass")
    server.refuse = answer(202, json.dumps(acknowledgement).encode())
    result = run(*server.arguments)

    assert result.ret == 0
    assert "flakemetry: " not in result.stderr.str()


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
