---
'@flakemetry/playwright-reporter': minor
'@flakemetry/vitest-reporter': minor
'@flakemetry/jest-reporter': minor
'@flakemetry/wdio-reporter': minor
---

A large run with many steps is no longer refused with `413` and lost. It is sent in several requests and stored as one run.

A server that does not answer no longer holds the test run for minutes. One request may take 30 seconds and the whole delivery 5 minutes. Change that with the `timeoutMs` and `budgetMs` options, or with `FLAKEMETRY_REQUEST_TIMEOUT_MS` and `FLAKEMETRY_DELIVERY_BUDGET_MS`. What is left when the time is up is skipped with one line on stderr, and the run is buffered when `FLAKEMETRY_BUFFER_DIR` is set.
