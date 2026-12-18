---
'@flakemetry/contracts': patch
'@flakemetry/sdk': patch
'@flakemetry/cli': patch
'@flakemetry/api': patch
'@flakemetry/worker': patch
---

A run that cannot be stored is refused with the reason. Before, the API answered `202` for a test or a run longer than 24.8 days, the worker could not store it, and the run was lost without a word. The same happened with a number over 2,147,483,647 in `attempt`, `prNumber`, `shardIndex` or `shardTotal`, with a date outside the years 1 to 9999, and over OTLP with a contract version, a time or an integer that cannot be read. Now the answer is `400` and names the field or the span. A step with no name, which OpenTelemetry allows, no longer loses the run.

`flakemetry junit`, `allure` and `xcresult` end a run when its tests ended, not when the report is uploaded. So a report from last month is stored with the right duration, where before it was lost. A report sent to `POST /v1/ingest/junit` and one read by `flakemetry import` got a duration of 0 ms, and now get one from their tests too. Runs that are already stored keep the duration they have.

The reporters send a duration that cannot be stored as 0 ms, so one broken clock does not cost the run. `@flakemetry/contracts` has the limit as `MAX_DURATION_MS`.
