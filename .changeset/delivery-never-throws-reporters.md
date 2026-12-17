---
'@flakemetry/playwright-reporter': patch
'@flakemetry/vitest-reporter': patch
'@flakemetry/jest-reporter': patch
'@flakemetry/wdio-reporter': patch
---

The reporter no longer fails a green test run. Results that do not fit the contract, a `FLAKEMETRY_COMMIT_SHA` that is not a SHA and a results file that cannot be written used to end the run with exit code 1. Each is now one line on stderr, and the rest of the results are still sent.

A run of more than 5,000 tests arrives, in parts of one CI run, and a test that throws an error with no message no longer loses the whole run.
