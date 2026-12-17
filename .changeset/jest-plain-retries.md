---
'@flakemetry/jest-reporter': patch
---

A test that fails and then passes on a retry is recorded as flaky with plain `jest.retryTimes(n)`. Before, it was recorded as a pass unless `logErrorsBeforeRetry: true` was set. With that option on, the flaky test now also carries the error of its first failed try.
