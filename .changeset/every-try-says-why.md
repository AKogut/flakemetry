---
'@flakemetry/sdk': minor
'@flakemetry/vitest-reporter': minor
'@flakemetry/jest-reporter': minor
---

A flaky test under Vitest or Jest says why its first try failed. Each failed try is its own execution with its own error, and the last one links to the first, as the Playwright and WebdriverIO reporters do it. Before, the tries were one execution without an error, so a flaky test had no error group and no root-cause analysis. The run stays passed when a retry rescued the test.

- Jest keeps the errors of failed tries only with `jest.retryTimes(2, { logErrorsBeforeRetry: true })`. Without it nothing changes.
- Tests from Jest 30 and later have their own start, not the start of the run.
- A test that fails on every try under Vitest has the error of each try. It had only the first.
- `test.fails` with a retry under Vitest 1 to 4 is a pass when it failed as expected. It read as flaky.
