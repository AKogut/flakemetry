---
'@flakemetry/playwright-reporter': patch
---

A test marked `test.fail()` is now recorded as Playwright counts it. A failure it expected is a `pass`, or `flaky` on a retry, and carries no error, where it used to be a `fail` with the assertion's error, so a known defect covered by such a test was scored as unstable and its error joined the failures. A pass it did not expect is a `fail` with Playwright's message, `Expected to fail, but passed.`, where it used to be a `pass` in a run Playwright failed. `statusFromResult` takes the test's expected status as an optional third argument, `'passed'` when left out, so a caller that passes two arguments gets the results it got before.
