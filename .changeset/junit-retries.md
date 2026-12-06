---
'@flakemetry/contracts': minor
'@flakemetry/cli': minor
---

A JUnit report now keeps the attempts of a retried test. Surefire's and Failsafe's `<flakyFailure>`, `<flakyError>`, `<rerunFailure>` and `<rerunError>` become failed attempts, and a `<testcase>` repeated after a failure (Gradle's test-retry plugin, `gotestsum --rerun-fails`) becomes the next attempt, each with its `attempt` number and a `retryOfIndex` that points at the first. A pass after a failure is recorded as `flaky`. Three things change for reports that carry retries: one whose rerun passed uploads as a passed run, where the repeated testcase used to make it failed; a Surefire flaky test, which uploaded as a plain pass, shows its failed attempts; and a retried test adds one execution per attempt to the run. A report with no retries reads as before.
