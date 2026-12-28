from __future__ import annotations

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, Iterator, List, Optional

import pytest

SERVER_LIMIT = 8 * 1024 * 1024
CI_VARIABLES = ("FLAKEMETRY_", "GITHUB_", "GITLAB_", "CI_", "CIRCLE", "JENKINS_")


class IngestServer:
    def __init__(self) -> None:
        self.statuses: List[int] = []
        self.batches: List[Dict[str, Any]] = []
        self.refuse: Optional[Callable[[BaseHTTPRequestHandler], None]] = None
        self._http = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self._thread = threading.Thread(target=self._http.serve_forever, daemon=True)
        self._thread.start()

    @property
    def arguments(self) -> List[str]:
        host, port = self._http.server_address[:2]
        return ["--flakemetry-endpoint", f"http://{host}:{port}", "--flakemetry-token", "fmk_test"]

    @property
    def executions(self) -> List[Dict[str, Any]]:
        return [execution for batch in self.batches for execution in batch["executions"]]

    def _handler(self) -> type:
        server = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers["Content-Length"]))
                if server.refuse:
                    server.refuse(self)
                    return
                status = 413 if len(body) > SERVER_LIMIT else 202
                if status == 202:
                    server.batches.append(json.loads(body))
                server.statuses.append(status)
                answer = json.dumps({"receiptId": "job", "acceptedExecutions": 1}).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(answer)))
                self.end_headers()
                self.wfile.write(answer)

            def log_message(self, *_: object) -> None:
                pass

        return Handler

    def close(self) -> None:
        self._http.shutdown()
        self._http.server_close()


@pytest.fixture(autouse=True)
def outside_ci(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in list(os.environ):
        if name.startswith(CI_VARIABLES):
            monkeypatch.delenv(name)


@pytest.fixture
def server() -> Iterator[IngestServer]:
    ingest = IngestServer()
    yield ingest
    ingest.close()


@pytest.fixture
def run(pytester: pytest.Pytester) -> Callable[..., pytest.RunResult]:
    def run_pytest(*args: object) -> pytest.RunResult:
        output = pytester.path / "out.json"
        output.unlink(missing_ok=True)
        return pytester.runpytest_subprocess(f"--flakemetry-output={output}", *args)

    return run_pytest


@pytest.fixture
def batch(pytester: pytest.Pytester) -> Callable[[], Dict[str, Any]]:
    return lambda: json.loads((pytester.path / "out.json").read_text(encoding="utf-8"))
