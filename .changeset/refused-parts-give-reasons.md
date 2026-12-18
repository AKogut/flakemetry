---
'@flakemetry/sdk': patch
'@flakemetry/cli': patch
---

Refusals that were silent give their reason.

- The server can take a run over OTLP and refuse some of its spans, for example when a trace is over the limit. The reporters did not look at that answer. They print one line now, with the number of spans and the reason. The exit code of the tests does not change.
- `flakemetry gate`, `flakemetry flaky` and `flakemetry quarantine` say what the server wrote, and not only the status.
