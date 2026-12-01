# @flakemetry/wdio-reporter

## 0.1.0

### Minor Changes

- 3e011ff: New package: `@flakemetry/wdio-reporter`, a WebdriverIO reporter for WebdriverIO 9 and 10 with Mocha and Jasmine. It records every attempt of every test, so a test that passes on a Mocha retry is recorded as flaky. A failed `before` or `after` hook is recorded as a failure under the hook's name, and a test that never ran because of it is recorded as skipped. When the config runs more than one capability, each test gets its capability as the variant, from `flakemetry:variant` or from `platformName` with `browserName` or `appium:deviceName`. WebdriverIO commands become spans of the test. Each worker delivers its own batch under its own idempotency key, and writes its own file when `FLAKEMETRY_OUTPUT_FILE` is set. A delivery problem never fails the run.
