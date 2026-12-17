---
'@flakemetry/sdk': minor
---

A run larger than the 8 MB the server takes in one request now arrives. The SDK knows the size before it sends, cuts the run into several OTLP exports, and the server puts them together into one run, also when the transport is `json`. Past 5,000 executions, 100,000 spans or 24 MB of results the run is stored in parts that share one CI run. Steps are left out only when one test alone does not fit, with one line on stderr.

Every request has a timeout, 30 seconds by default, and `deliverRun` has a budget for everything it sends, 5 minutes by default. Set them with `timeoutMs` and `budgetMs`, or with `FLAKEMETRY_REQUEST_TIMEOUT_MS` and `FLAKEMETRY_DELIVERY_BUDGET_MS`. A server that accepts a connection and never answers no longer holds the test run for minutes. What is left is skipped with one line, and the run is buffered when a buffer directory is set.

The OTLP export goes out through `fetch`, like every other request, so the `OTEL_EXPORTER_OTLP_*` variables meant for your own application no longer change it. A run that failed with no failing test, such as one with an error outside the tests, is now stored as failed over OTLP too, as it already was over JSON.
