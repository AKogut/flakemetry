from __future__ import annotations

import json
import re
import socket
import threading
from contextlib import suppress
from typing import Any, List

MAX_REASON_LENGTH = 300
MAX_BODY_BYTES = 1024 * 1024
MAX_BODY_SECONDS = 2


def one_line(text: str, token: str) -> str:
    for spelling in (token.strip(), repr(token)[1:-1], repr(token.encode())[2:-1]):
        if spelling:
            text = text.replace(spelling, "***")
    text = re.sub(r"fmk_\w+", "***", text)
    text = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", text)
    return " ".join(re.sub(r"[\x00-\x1f\x7f-\x9f]", " ", text).split())[:MAX_REASON_LENGTH]


def read_short_body(response: Any) -> bytes:
    connection = socket.fromfd(response.fileno(), socket.AF_INET, socket.SOCK_STREAM)

    def hang_up() -> None:
        with suppress(OSError):
            connection.shutdown(socket.SHUT_RDWR)

    timer = threading.Timer(MAX_BODY_SECONDS, hang_up)
    timer.daemon = True
    timer.start()
    try:
        return response.read(MAX_BODY_BYTES)
    finally:
        timer.cancel()
        connection.close()


def joined(*texts: Any) -> str:
    return ": ".join(text.strip() for text in texts if isinstance(text, str) and text.strip())


def explanation_in(body: bytes) -> str:
    answer = json.loads(body)
    issues: List[Any] = answer["issues"] if isinstance(answer.get("issues"), list) else []
    first = issues[0] if issues and isinstance(issues[0], dict) else {}
    issue = joined(first.get("path"), first.get("message"))
    if issue and len(issues) > 1:
        issue += f", and {len(issues) - 1} more"
    return joined(answer.get("error"), answer.get("message"), issue)


def is_acknowledged(response: Any) -> bool:
    with suppress(Exception):
        receipt = json.loads(read_short_body(response)).get("receiptId")
        return isinstance(receipt, str) and receipt != ""
    return False


def describe_refusal(refusal: Any, token: str) -> str:
    explanation = ""
    with suppress(Exception):
        location = refusal.headers.get("Location")
        if 300 <= refusal.code < 400 and location:
            explanation = f"redirects to {location.partition('?')[0]}"
        else:
            explanation = explanation_in(read_short_body(refusal))
    return one_line(joined(str(refusal.code), explanation), token)
