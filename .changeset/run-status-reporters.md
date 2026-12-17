---
'@flakemetry/playwright-reporter': minor
'@flakemetry/vitest-reporter': minor
'@flakemetry/jest-reporter': minor
'@flakemetry/wdio-reporter': minor
---

The stored status of a run is the one the runner gave it. A Playwright or WebdriverIO run that went green on a retry is no longer failed, and a run that failed with every test green is no longer passed, or missing in WebdriverIO.

A failure outside the tests is now visible in the run, with its error: a file that does not load, a hook that throws, an unhandled error, a Playwright global setup or teardown. It is a failed execution called `(failed to load)` or `(error outside the tests)`, under the file it came from. For a spec file that does not load WebdriverIO gives reporters no error, so the execution points to the output of the worker.

A Playwright test that `maxFailures` or Ctrl+C cut short is skipped and not failed.
