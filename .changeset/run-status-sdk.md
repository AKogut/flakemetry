---
'@flakemetry/sdk': minor
---

The SDK sends the status `finishRun` was given, over OTLP as over JSON. Before, one failed attempt made an OTLP run failed, even when the test passed on a retry. In a run sent in parts, only a part with a test that never passed is failed.

`failuresOutsideTests` turns errors outside the tests into failed executions, under the titles `FAILED_TO_LOAD` and `OUTSIDE_THE_TESTS`. `lastingFailures` gives the tests whose last attempt failed.
