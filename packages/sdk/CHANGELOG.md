# @flakemetry/sdk

## 1.4.5

### Patch Changes

- Updated dependencies [d108850]
- Updated dependencies [d108850]
- Updated dependencies [d7b23f0]
  - @flakemetry/core@1.6.0
  - @flakemetry/contracts@1.6.2

## 1.4.4

### Patch Changes

- cc29e29: An OpenTelemetry run with more than 5,000 tests is no longer refused by the server. It is stored in
  parts of one CI run, as the reporters and the CLI already send a large run. `assembleOtlpRun` returns
  such a run whole, and the new `splitForStorage` cuts a run into parts that can all be stored.
- Updated dependencies [76c2eb1]
- Updated dependencies [cc29e29]
- Updated dependencies [fe71b95]
- Updated dependencies [ec6cdc7]
  - @flakemetry/core@1.5.1
  - @flakemetry/contracts@1.6.1

## 1.4.3

### Patch Changes

- Updated dependencies [575117f]
  - @flakemetry/core@1.5.0

## 1.4.2

### Patch Changes

- ac035b6: A run sent over OTLP counts as delivered only when the answer is one an OTLP receiver gives: `{}`, a `partialSuccess`, protobuf or an empty body. Before, any answer with the status 200 counted. With a proxy that redirects to its login page, the reporter said nothing, the run was lost, and the runs kept in `FLAKEMETRY_BUFFER_DIR` were deleted. Now the run is sent as JSON, one line on stderr says why, and a run that could not be sent stays in the directory or is added to it.
  
  A run can be kept in `FLAKEMETRY_BUFFER_DIR` whatever `FLAKEMETRY_IDEMPOTENCY_KEY` holds. Before, a key with a `/`, such as `acme/shop-42`, could not be written to disk. The key itself is sent unchanged, and files from an earlier version are still sent.

## 1.4.1

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0
  - @flakemetry/core@1.4.0

## 1.4.0

### Minor Changes

- dd131b0: A flaky test under Vitest or Jest says why its first try failed. Each failed try is its own execution with its own error, and the last one links to the first, as the Playwright and WebdriverIO reporters do it. Before, the tries were one execution without an error, so a flaky test had no error group and no root-cause analysis. The run stays passed when a retry rescued the test.
  
  - Jest keeps the errors of failed tries only with `jest.retryTimes(2, { logErrorsBeforeRetry: true })`. Without it nothing changes.
  - Tests from Jest 30 and later have their own start, not the start of the run.
  - A test that fails on every try under Vitest has the error of each try. It had only the first.
  - `test.fails` with a retry under Vitest 1 to 4 is a pass when it failed as expected. It read as flaky.

### Patch Changes

- Updated dependencies [e4a724e]
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/core@1.3.2
  - @flakemetry/contracts@1.5.0

## 1.3.2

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
- Updated dependencies [3032555]
- Updated dependencies [59c4c3c]
- Updated dependencies [f142d8a]
  - @flakemetry/contracts@1.4.0
  - @flakemetry/core@1.3.1

## 1.3.1

### Patch Changes

- 2ce9b07: `POST /v1/artifacts/presign` takes names of up to 1,024 characters. It answers `400` to a request with a longer one and says which artifact it was. Before, only the size of the whole request was limited.
  
  The reporters, the CLI and the GitHub Action ask with a short form of a longer name. The file is stored, and the test keeps the whole name. A stored file always had a short name, so the place of the files does not change.
  
  An older reporter that sends a longer name gets the `400` for that request. Its attachments are then not stored, and the results of the run still arrive.
- 98a45e3: A run that cannot be stored is refused with the reason. Before, the API answered `202` for a test or a run longer than 24.8 days, the worker could not store it, and the run was lost without a word. The same happened with a number over 2,147,483,647 in `attempt`, `prNumber`, `shardIndex` or `shardTotal`, with a date outside the years 1 to 9999, and over OTLP with a contract version, a time or an integer that cannot be read. Now the answer is `400` and names the field or the span. A step with no name, which OpenTelemetry allows, no longer loses the run.
  
  `flakemetry junit`, `allure` and `xcresult` end a run when its tests ended, not when the report is uploaded. So a report from last month is stored with the right duration, where before it was lost. A report sent to `POST /v1/ingest/junit` and one read by `flakemetry import` got a duration of 0 ms, and now get one from their tests too. Runs that are already stored keep the duration they have.
  
  The reporters send a duration that cannot be stored as 0 ms, so one broken clock does not cost the run. `@flakemetry/contracts` has the limit as `MAX_DURATION_MS`.
- 6cbe4c3: Tests whose parameters differ only inside a nested object are told apart. Before, the keys inside nested objects were ignored, so `{ user: { role: 'admin' } }` and `{ user: { role: 'guest' } }` shared one history, and when one of them failed, both looked flaky.
  
  Nothing changes for flat parameters, variants and lists of plain values: their tests keep their history, quarantine and score.
  
  Tests with nested parameters are put right by their next run. The case that was reported first keeps the shared history and the quarantine. Every other case starts a new history without a quarantine, so if it fails, it can break a build again. The runs that are already stored stay together, because nothing recorded which case each of them was. A test with nested parameters that had also moved or been renamed keeps its history when its next run is of a new commit. When that run repeats a commit that was already reported, the test starts a new history.
  
  Update the SDK together with the server. An older SDK still takes two such cases for attempts of one test when it sends a run over OTLP.
- 98a45e3: A refused upload says why. The line on stderr was `upload skipped (status 400)`, and the reason had to be looked up with `curl`. Now it has the error and the first field that is wrong, cut to one line: `upload skipped (status 400: invalid_payload: executions.0.durationMs: a duration can be at most 2147483647 ms, about 24.8 days)`. The reporters, the CLI, the GitHub Action and the pytest plugin all do this, for the run, the artifacts, CODEOWNERS and the notification routing.
  
  An answer that is not from Flakemetry, such as the page of a proxy, leaves the status alone. One that is huge or never ends is given up after 1 MB or 2 seconds. Before, it could hold the end of the test run until the timeout.
  
  The token of the project is never printed. Before, a token with a line break inside was shown whole in the error.
- ca5aa7c: Refusals that were silent give their reason.
  
  - The server can take a run over OTLP and refuse some of its spans, for example when a trace is over the limit. The reporters did not look at that answer. They print one line now, with the number of spans and the reason. The exit code of the tests does not change.
  - `flakemetry gate`, `flakemetry flaky` and `flakemetry quarantine` say what the server wrote, and not only the status.
- b720e38: A retry sent over OTLP points at the attempt it repeats. Before, when tests ran in parallel, it could be stored as a retry of another test, because the server read the place of the attempt in the order the tests started and the reporter counted it in the order they ended.
  
  The reporters now send the place of every test in the run as `test.index`. The server also finds the right attempt for reporters that are already installed and do not send it, so updating the server alone is enough. Links that are already stored wrong stay as they are. No score and no page reads them, only the export does.
- b720e38: Runs whose commit is not known are no longer compared with one another as one commit. They are stored with the commit `0000000`, and the score took them all for the same code. A test that was green before a change and red after it looked like a flake: the same twelve runs scored 0.63 without commits and 0.23 with them. Now only the retries inside one such run count as results on one commit.
  
  Two more places made the same mistake. Bisect could say that a test failed on the same commit as its last green run, or name `0000000` as the commit that broke it. Now it leaves these runs out. And a failure that many tests shared was set aside because the test had passed in another run without a commit. Now such a failure counts.
  
  A test gets its new score the next time it runs. `@flakemetry/contracts` has the placeholder as `UNKNOWN_COMMIT`, with `isKnownCommit` to check for it.
- Updated dependencies [2ce9b07]
- Updated dependencies [a092c95]
- Updated dependencies [6136295]
- Updated dependencies [98a45e3]
- Updated dependencies [967d549]
- Updated dependencies [6cbe4c3]
- Updated dependencies [6a3c9b2]
- Updated dependencies [07205ae]
- Updated dependencies [3dc2d2b]
- Updated dependencies [b720e38]
- Updated dependencies [38098f9]
- Updated dependencies [ae0bff2]
- Updated dependencies [b720e38]
- Updated dependencies [bd1be36]
  - @flakemetry/contracts@1.3.0
  - @flakemetry/core@1.3.0

## 1.3.0

### Minor Changes

- e4eb87d: The SDK sends the status `finishRun` was given, over OTLP as over JSON. Before, one failed attempt made an OTLP run failed, even when the test passed on a retry. In a run sent in parts, only a part with a test that never passed is failed.
  
  `failuresOutsideTests` turns errors outside the tests into failed executions, under the titles `FAILED_TO_LOAD` and `OUTSIDE_THE_TESTS`. `lastingFailures` gives the tests whose last attempt failed.

### Patch Changes

- dd6d7b2: `uploadArtifacts` asks for a separate name for each attachment of an execution, so two with one name, or with names the server stores as one, no longer end up as one file. The first keeps its name, the next ones get a number before the extension, `shot-2.png`. The `name` in the results does not change.
  
  `deliverRun` adds a digest of the results to the key of a sharded run too, so `…-shard1` becomes `…-shard1-<digest>` and two jobs with the same shard number have different keys. The same results still give the same key, a run with no tests keeps the key it had, and `FLAKEMETRY_IDEMPOTENCY_KEY` is used as given.
- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [403ede2]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/core@1.2.0

## 1.2.0

### Minor Changes

- 5e69149: `deliverRun` no longer rejects. A run that breaks the contract, a results file that cannot be written and a buffer directory that cannot be read each end as one line on stderr that says what was not sent and why, and whatever still can be sent is sent. `deliverSafely` and `recordSafely` give the same guard to the work a reporter does before it.
  
  A run of more than 5,000 executions is sent in parts that share one CI run id, with every attempt of a test in the same part. `toIngestBatch` returns the whole run, and `IngestClient.send` cuts it.
  
  One bad field no longer costs the run. An error with no message becomes `test failed`, a test or a step with no title becomes `(no title)`, a commit that is not a SHA counts as missing, and an idempotency key or a variant of the wrong length is fitted to the contract.
- 9dc9c98: A run larger than the 8 MB the server takes in one request now arrives. The SDK knows the size before it sends, cuts the run into several OTLP exports, and the server puts them together into one run, also when the transport is `json`. Past 5,000 executions, 100,000 spans or 24 MB of results the run is stored in parts that share one CI run. Steps are left out only when one test alone does not fit, with one line on stderr.
  
  Every request has a timeout, 30 seconds by default, and `deliverRun` has a budget for everything it sends, 5 minutes by default. Set them with `timeoutMs` and `budgetMs`, or with `FLAKEMETRY_REQUEST_TIMEOUT_MS` and `FLAKEMETRY_DELIVERY_BUDGET_MS`. A server that accepts a connection and never answers no longer holds the test run for minutes. What is left is skipped with one line, and the run is buffered when a buffer directory is set.
  
  The OTLP export goes out through `fetch`, like every other request, so the `OTEL_EXPORTER_OTLP_*` variables meant for your own application no longer change it. A run that failed with no failing test, such as one with an error outside the tests, is now stored as failed over OTLP too, as it already was over JSON.

### Patch Changes

- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/contracts@1.1.0
  - @flakemetry/core@1.1.1

## 1.1.0

### Minor Changes

- 3424a7c: `flakemetry upload` and `flakemetry run` send the screenshots, videos and traces a results file names, and not only the results. The file now records the directory its artifact paths start from, and the artifacts a reporter has already sent. A run with more than 200 artifacts is sent in several requests instead of losing all of them, a file that cannot be sent no longer stops the others, and a run sent with the `json` transport keeps the link to its artifacts.

## 1.0.1

### Patch Changes

- Updated dependencies [5f3d3f8]
- Updated dependencies [6840e11]
  - @flakemetry/core@1.1.0

## 1.0.0

### Major Changes

- d3f1991: 1.0, with nothing to change on your side: this version makes no breaking change compared with the release before it. Options, environment variables, commands, exports, the Node version (22.15 or later) and the accepted test runner versions are the same.
  
  What changes is the promise. From here a breaking change to a package comes only in a new major version, and so does raising the minimum Node version or no longer accepting a test runner version. A range such as `^1.0.0` therefore takes new features and fixes and nothing that breaks. [Versions and compatibility](https://akogut.github.io/flakemetry/reference/versioning) says what counts as breaking for the packages, `flakemetry.yml`, the REST API, the OTLP conventions and the database.
  
  If your `package.json` has a 0.x range such as `^0.5.1`, change it to `^1.0.0`: a 0.x range never reaches 1.0.

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/core@1.0.0

## 0.5.1

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/core@0.4.2

## 0.5.0

### Minor Changes

- 47937b0: `emitRunSpans` sets `flakemetry.trace.span_count` on the `test.run` span to the number of spans it emits for the run, the run span included. The API stores a run as soon as it has that many of its spans, so a run the reporters send in one request is stored at once instead of after the 15 seconds the API waits for the rest of a run without the count.

### Patch Changes

- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0
  - @flakemetry/core@0.4.1

## 0.4.2

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/core@0.4.0

## 0.4.1

### Patch Changes

- 13a3128: The SDK strips trailing slashes from an endpoint without a regular expression. The old one took time that grew with the square of the number of slashes inside the URL, which a long run of slashes could turn into seconds.
- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/core@0.3.1

## 0.4.0

### Minor Changes

- e537939: Node 22.15 or later is now required, and each package declares it in `engines`. `@flakemetry/sdk` moves to OpenTelemetry 3, which needs that Node and `@opentelemetry/api` 1.10; the reporters are tested on Node 22.15 exactly.
- d067b41: A run that fails before any test executes is no longer invisible. `flakemetry run` reports a failed run with no tests when the command fails without writing results, and still exits with the command's code. A run now also records its variant from `FLAKEMETRY_VARIANT`.
- 8266a7b: A test's browser, platform or target is now part of its identity. Playwright records the project as the variant when a config has more than one, and `FLAKEMETRY_VARIANT` or `flakemetry import --variant` sets it for any other runner, so a test that always fails on one browser no longer reads as flaky everywhere. A single-project config keeps its identities and history. Parameters now travel over OTLP too, which they did not before, so both transports produce the same identity.

### Patch Changes

- 2621169: Jobs of a CI matrix no longer lose their results. Reporters add a digest of the results to the idempotency key, so jobs that share a CI run id get their own key and their artifacts no longer overwrite each other. `flakemetry upload`, `flakemetry junit` and `flakemetry import` now say when the server already had a run, instead of reporting it as uploaded.
- Updated dependencies [cd650e8]
- Updated dependencies [a39cda2]
- Updated dependencies [52c2efa]
- Updated dependencies [6d1a75e]
- Updated dependencies [be44ef1]
- Updated dependencies [29227ef]
- Updated dependencies [ecf9da1]
- Updated dependencies [2621169]
- Updated dependencies [e537939]
- Updated dependencies [5644555]
- Updated dependencies [3b96511]
- Updated dependencies [d067b41]
- Updated dependencies [a8c2e78]
- Updated dependencies [8266a7b]
  - @flakemetry/contracts@0.5.0
  - @flakemetry/core@0.3.0

## 0.3.0

### Minor Changes

- 4667bbd: Node 22.12 or later is now required, and each package declares it in `engines`. Node 20 reached end-of-life in April 2026; the reporters are tested on Node 22.12 exactly.

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/core@0.2.0

## 0.2.3

### Patch Changes

- 49cb6b1: Dependency updates: OpenTelemetry 2.11 / 0.222 in the SDK, zod 4.6 in the contracts, and newer `yaml` and `fast-xml-parser` in the CLI.
- 2d07cc2: File paths are normalized by segment, so equivalent spellings of a path give one fingerprint. `/./tests/a.spec.ts`, `././tests/a.spec.ts`, `tests//a.spec.ts` and `tests/./a.spec.ts` used to give different fingerprints, which could split one test's history across identities when it was reported through more than one route. Paths without such segments normalize exactly as before, so existing fingerprints do not change.
- b23f674: Sharded Jest and Vitest runs keep every shard. Each shard of one CI run used to get the same idempotency key, so the API kept the first shard and dropped the rest as re-deliveries. The reporters now pass the runner's `--shard` to the SDK, and the SDK reads `FLAKEMETRY_SHARD_INDEX` / `FLAKEMETRY_SHARD_TOTAL`, which were documented but never read, for suites split some other way.
- 2682df5: TypeScript projects that load these packages with `require` now get CommonJS type declarations. Every package pointed both `import` and `require` at the ESM declaration file, so under `moduleResolution: node16` a CommonJS consumer got types describing an ES module ("masquerading as ESM"). The files that run are unchanged.
- Updated dependencies [63cd348]
- Updated dependencies [49cb6b1]
- Updated dependencies [2d07cc2]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/core@0.1.3

## 0.2.2

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/core@0.1.2

## 0.2.1

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/core@0.1.1

## 0.2.0

### Minor Changes

- 3187041: Detect GitLab CI, CircleCI and Jenkins.

  Runs outside GitHub Actions were reported as `local`, at commit `0000000` on branch
  `local`. A whole project's history collapsing onto one commit is read by scoring as
  "same commit, different result" — the flakiness signal — so it manufactured flakiness for
  every test on those platforms, left the pull-request gate without a base branch to
  compare against, and fell back to a per-process idempotency key so parallel jobs never
  deduplicated.

  CircleCI numbers its parallel containers from zero and Flakemetry from one; the index is
  translated so a shard means the same thing whichever platform produced it.

## 0.1.0

### Minor Changes

- b2a2d3d: First public release of the Flakemetry packages: the OpenTelemetry SDK and Playwright reporter for shipping tests as traces, the shared zod contracts and identity/scoring core, and the `flakemetry` CLI.

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
  - @flakemetry/core@0.1.0
