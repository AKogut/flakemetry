# @flakemetry/wdio-reporter

## 1.2.8

### Patch Changes

- Updated dependencies [d108850]
  - @flakemetry/contracts@1.6.2
  - @flakemetry/sdk@1.4.5

## 1.2.7

### Patch Changes

- 0c5b5dd: A dry run of Mocha, `mochaOpts.dryRun`, sends nothing. Before, every test was recorded as passed though none ran.
- Updated dependencies [cc29e29]
- Updated dependencies [ec6cdc7]
  - @flakemetry/contracts@1.6.1
  - @flakemetry/sdk@1.4.4

## 1.2.6

### Patch Changes

- @flakemetry/sdk@1.4.3

## 1.2.5

### Patch Changes

- ac035b6: A run sent over OTLP counts as delivered only when the answer is one an OTLP receiver gives: `{}`, a `partialSuccess`, protobuf or an empty body. Before, any answer with the status 200 counted. With a proxy that redirects to its login page, the reporter said nothing, the run was lost, and the runs kept in `FLAKEMETRY_BUFFER_DIR` were deleted. Now the run is sent as JSON, one line on stderr says why, and a run that could not be sent stays in the directory or is added to it.
  
  A run can be kept in `FLAKEMETRY_BUFFER_DIR` whatever `FLAKEMETRY_IDEMPOTENCY_KEY` holds. Before, a key with a `/`, such as `acme/shop-42`, could not be written to disk. The key itself is sent unchanged, and files from an earlier version are still sent.
- Updated dependencies [ac035b6]
  - @flakemetry/sdk@1.4.2

## 1.2.4

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0
  - @flakemetry/sdk@1.4.1

## 1.2.3

### Patch Changes

- Updated dependencies [dd131b0]
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/sdk@1.4.0
  - @flakemetry/contracts@1.5.0

## 1.2.2

### Patch Changes

- 3032555: A run whose date cannot be real no longer spoils the lists. Before, a run in the year 1, which some tools write when they do not know the time, had no row in the health of suites, and a run in 2090 stayed the first in the list of runs for good.
  
  - **Reports.** A JUnit or Allure report with a time before the year 2000 or more than one day ahead of now counts as a report without a time, so it is dated by its upload. `flakemetry import` passes such a date over and takes the next one it knows. Real old dates are kept, so old history can still be imported.
  - **API.** `POST /v1/ingest` and OTLP answer `400` for such a date, name the field or the span, and say to check the clock. A clock that is a few hours wrong is still accepted. A run that was accepted by an older version is still stored.
  - **Reporters.** A run from a device whose clock was not set gets its time from its end or from the moment of the upload, so it is not refused.
  
  `@flakemetry/contracts` has the check as `isRealDate`.
- e3598c9: When the storage refuses a screenshot, a video or a trace, `flakemetry upload` and the reporters say so and name its answer, for example `2 artifact(s) refused by the storage with status 403: SignatureDoesNotMatch`. Before, they said that the files were missing or too large.
- Updated dependencies [9d105cf]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [59c4c3c]
- Updated dependencies [f142d8a]
- Updated dependencies [e3598c9]
  - @flakemetry/contracts@1.4.0
  - @flakemetry/sdk@1.3.2

## 1.2.1

### Patch Changes

- 98a45e3: A refused upload says why. The line on stderr was `upload skipped (status 400)`, and the reason had to be looked up with `curl`. Now it has the error and the first field that is wrong, cut to one line: `upload skipped (status 400: invalid_payload: executions.0.durationMs: a duration can be at most 2147483647 ms, about 24.8 days)`. The reporters, the CLI, the GitHub Action and the pytest plugin all do this, for the run, the artifacts, CODEOWNERS and the notification routing.
  
  An answer that is not from Flakemetry, such as the page of a proxy, leaves the status alone. One that is huge or never ends is given up after 1 MB or 2 seconds. Before, it could hold the end of the test run until the timeout.
  
  The token of the project is never printed. Before, a token with a line break inside was shown whole in the error.
- b720e38: A retry sent over OTLP points at the attempt it repeats. Before, when tests ran in parallel, it could be stored as a retry of another test, because the server read the place of the attempt in the order the tests started and the reporter counted it in the order they ended.
  
  The reporters now send the place of every test in the run as `test.index`. The server also finds the right attempt for reporters that are already installed and do not send it, so updating the server alone is enough. Links that are already stored wrong stay as they are. No score and no page reads them, only the export does.
- Updated dependencies [2ce9b07]
- Updated dependencies [a092c95]
- Updated dependencies [6136295]
- Updated dependencies [98a45e3]
- Updated dependencies [6cbe4c3]
- Updated dependencies [98a45e3]
- Updated dependencies [ca5aa7c]
- Updated dependencies [3dc2d2b]
- Updated dependencies [b720e38]
- Updated dependencies [ae0bff2]
- Updated dependencies [b720e38]
  - @flakemetry/contracts@1.3.0
  - @flakemetry/sdk@1.3.1

## 1.2.0

### Minor Changes

- e4eb87d: The stored status of a run is the one the runner gave it. A Playwright or WebdriverIO run that went green on a retry is no longer failed, and a run that failed with every test green is no longer passed, or missing in WebdriverIO.
  
  A failure outside the tests is now visible in the run, with its error: a file that does not load, a hook that throws, an unhandled error, a Playwright global setup or teardown. It is a failed execution called `(failed to load)` or `(error outside the tests)`, under the file it came from. For a spec file that does not load WebdriverIO gives reporters no error, so the execution points to the output of the worker.
  
  A Playwright test that `maxFailures` or Ctrl+C cut short is skipped and not failed.

### Patch Changes

- dd6d7b2: Every attachment keeps its own file. When a test had two attachments with one name, the first was uploaded twice and the second never. They are stored apart now, and both still show the name you gave them. This works with the server you already run.
  
  Jobs with the same shard number no longer overwrite each other's attachments, such as shard 1 in Chromium and shard 1 in WebKit. The idempotency key of a sharded run in CI now ends with a digest of its results: `github_actions-9000001-1-shard1` becomes `github_actions-9000001-1-shard1-3f9a1c0b7d42`. If something of yours reads that key, expect the longer form. A key from `FLAKEMETRY_IDEMPOTENCY_KEY` stays as you set it.
- Updated dependencies [dd6d7b2]
- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [e4eb87d]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/sdk@1.3.0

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
