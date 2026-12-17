# @flakemetry/wdio-reporter

## 1.1.0

### Minor Changes

- 9dc9c98: A large run with many steps is no longer refused with `413` and lost. It is sent in several requests and stored as one run.
  
  A server that does not answer no longer holds the test run for minutes. One request may take 30 seconds and the whole delivery 5 minutes. Change that with the `timeoutMs` and `budgetMs` options, or with `FLAKEMETRY_REQUEST_TIMEOUT_MS` and `FLAKEMETRY_DELIVERY_BUDGET_MS`. What is left when the time is up is skipped with one line on stderr, and the run is buffered when `FLAKEMETRY_BUFFER_DIR` is set.

### Patch Changes

- 5e69149: The reporter no longer fails a green test run. Results that do not fit the contract, a `FLAKEMETRY_COMMIT_SHA` that is not a SHA and a results file that cannot be written used to end the run with exit code 1. Each is now one line on stderr, and the rest of the results are still sent.
  
  A run of more than 5,000 tests arrives, in parts of one CI run, and a test that throws an error with no message no longer loses the whole run.
- Updated dependencies [5e69149]
- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/sdk@1.2.0
  - @flakemetry/contracts@1.1.0

## 1.0.2

### Patch Changes

- Updated dependencies [3424a7c]
  - @flakemetry/sdk@1.1.0

## 1.0.1

### Patch Changes

- @flakemetry/sdk@1.0.1

## 1.0.0

### Major Changes

- d3f1991: 1.0, with nothing to change on your side: this version makes no breaking change compared with the release before it. Options, environment variables, commands, exports, the Node version (22.15 or later) and the accepted test runner versions are the same.
  
  What changes is the promise. From here a breaking change to a package comes only in a new major version, and so does raising the minimum Node version or no longer accepting a test runner version. A range such as `^1.0.0` therefore takes new features and fixes and nothing that breaks. [Versions and compatibility](https://akogut.github.io/flakemetry/reference/versioning) says what counts as breaking for the packages, `flakemetry.yml`, the REST API, the OTLP conventions and the database.
  
  If your `package.json` has a 0.x range such as `^0.5.1`, change it to `^1.0.0`: a 0.x range never reaches 1.0.

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/sdk@1.0.0

## 0.1.3

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/sdk@0.5.1

## 0.1.2

### Patch Changes

- Updated dependencies [47937b0]
- Updated dependencies [47937b0]
  - @flakemetry/sdk@0.5.0
  - @flakemetry/contracts@0.8.0

## 0.1.1

### Patch Changes

- 4c1b955: A spec file that `specFileRetries` runs again keeps its worker id, so with `FLAKEMETRY_OUTPUT_FILE` set its batch replaced the file of its first attempt, and the failed attempts that made WebdriverIO retry it were lost. The next batch of a worker now goes to the next free name, `flakemetry-results-0-0-retry1.json`, and no file is overwritten.
- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/sdk@0.4.2

## 0.1.0

### Minor Changes

- 3e011ff: New package: `@flakemetry/wdio-reporter`, a WebdriverIO reporter for WebdriverIO 9 and 10 with Mocha and Jasmine. It records every attempt of every test, so a test that passes on a Mocha retry is recorded as flaky. A failed `before` or `after` hook is recorded as a failure under the hook's name, and a test that never ran because of it is recorded as skipped. When the config runs more than one capability, each test gets its capability as the variant, from `flakemetry:variant` or from `platformName` with `browserName` or `appium:deviceName`. WebdriverIO commands become spans of the test. Each worker delivers its own batch under its own idempotency key, and writes its own file when `FLAKEMETRY_OUTPUT_FILE` is set. A delivery problem never fails the run.
