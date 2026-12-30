# @flakemetry/contracts

## 1.6.2

### Patch Changes

- d108850: The type of an error is cleaned of credentials like its message, and `isSecretName` tells whether a
  field named so holds one. Parameters that a server cleaned carry the hash of what they were, so
  `hashParams` gives the test the same identity as before, and the label of the test ends with the start
  of that hash, so two variants that differ only in a hidden value can still be told apart.

## 1.6.1

### Patch Changes

- cc29e29: An OpenTelemetry run with more than 5,000 tests is no longer refused by the server. It is stored in
  parts of one CI run, as the reporters and the CLI already send a large run. `assembleOtlpRun` returns
  such a run whole, and the new `splitForStorage` cuts a run into parts that can all be stored.
- ec6cdc7: A commit is read in lower case, so a run uploaded with a commit in upper case is found by the summary
  and the gate, whichever case they are asked in. A `since` or `until` outside the years 1 to 9999, and a
  `flakemetry.trace.span_count` over 2,147,483,647, are refused with the reason.

## 1.6.0

### Minor Changes

- 39662fa: Describe what every REST endpoint answers. `REST_ENDPOINTS` has the schema of each answer in `answer`, a name in `operationId` and more of the errors, and the schemas of the run summary, the quality gate and the errors are exported. `/openapi.json` is generated from them, so a client generated from it has types for the answers.
- 1bd8b5b: The comments on a pull request, from the summary and from the quality gate, say why a test failed. A flaky test has the error of its first failed try under its name. A failed test has its last error, and `first try: …` when that one was different.
  
  `GET /v1/runs/summary` and `GET /v1/runs/gate` have the first error in the new field `firstErrorMessage`. `@flakemetry/core` exports what the CLI and the server share for this: `errorHeadline`, `plainErrorText` and `isSameError`.

## 1.5.0

### Minor Changes

- aa966e3: `flakemetry flaky` leaves out the tests that never failed and never needed a retry, as the flaky board does. In a new project they were most of the list. `--all` shows them too.
  
  `GET /v1/flaky` has a new parameter for it, `withSignalOnly=true`, which works before `limit`. Without it the answer is the same as before.
- 20364c9: The parameters of a test stand next to its title in the pull request comment, the comment of the quality gate, `flakemetry gate`, `flakemetry flaky`, `flakemetry discord`, the messages to chats and the issues of the tracker: `test_login · browser="firefox"`. Only a parameter called `variant` did, so when a parametrised test failed for two values there were two rows that looked the same.
  
  `params` is a new field of a test in `GET /v1/runs/summary`, `/v1/runs/gate`, `/v1/runs/{runId}`, `/v1/tests/{testIdentityId}` and `/v1/flaky`. `variant` stays.

## 1.4.0

### Minor Changes

- 3032555: A run whose date cannot be real no longer spoils the lists. Before, a run in the year 1, which some tools write when they do not know the time, had no row in the health of suites, and a run in 2090 stayed the first in the list of runs for good.
  
  - **Reports.** A JUnit or Allure report with a time before the year 2000 or more than one day ahead of now counts as a report without a time, so it is dated by its upload. `flakemetry import` passes such a date over and takes the next one it knows. Real old dates are kept, so old history can still be imported.
  - **API.** `POST /v1/ingest` and OTLP answer `400` for such a date, name the field or the span, and say to check the clock. A clock that is a few hours wrong is still accepted. A run that was accepted by an older version is still stored.
  - **Reporters.** A run from a device whose clock was not set gets its time from its end or from the moment of the upload, so it is not refused.
  
  `@flakemetry/contracts` has the check as `isRealDate`.
- 3032555: The API refuses what it cannot store. Parameters of a test and attributes of a step with more than 200 levels of objects and arrays inside each other get `400` with the path of the field. Before, they got `500`, or `202` and the run was lost. An OTLP trace id or span id of more than 128 characters gets `400` too, where it was `500` for a run that came in several exports. The limits are listed in the docs, under Usage and limits.

### Patch Changes

- 9d105cf: The gate works for a base branch with any name Git allows, such as `feature/#12-login` or `release+1`. Until now the server refused such a name and the GitHub Action skipped the pull request with a green step. `GET /v1/runs/gate` answers 400 for a `strictness` it does not know instead of taking `new`, and the GitHub Action refuses it before it asks: with `strictness: Any` it used to pass commits that `any` blocks.
- 59c4c3c: An address or a request with a value nobody can use gets a normal answer instead of an error of the server. The Runs page shows the newest runs when its address holds a broken `cursor` or `branch`, and the sign-in page opens when `next` is in the address twice. The API answers `400` to text with a NUL character in the reason of a quarantine and in the channels of `flakemetry.yml`, and says in words which parameter is wrong.
  
  When the API does fail, for example because it cannot reach its database, the answer is `internal_error` with the id of the request, and the reason is in the log under that id. Before, the answer held the text of the database driver.
- f142d8a: The Policy page shows for every setting which value applies and where it comes from. Eight settings did not say it: when a `FLAKEMETRY_*` variable on the server overrode the CI cost, the developer cost, the minutes lost or the tracker settings, the page kept showing the saved value and never said that it had no effect. It now names the variable. The page also says that retention works the other way round: there the variable is only the default. The Data page shows how long artifacts are really kept, which is never shorter than the executions they belong to.

## 1.3.0

### Minor Changes

- 6136295: Tests from PHPUnit and `node --test` reports are known by the right name, and a PHPUnit failure by its assertion.
  
  - **Paths.** Both tools write absolute paths, so a test was another test on every machine with another folder. `flakemetry junit` and `flakemetry import` now take the folder they run in off the paths. `--root-dir` names another folder, such as the one in a container or on CI. `POST /v1/ingest/junit` cannot know the folder and stores the paths as you send them.
  - **Suites of `node --test`.** Older versions of Node, such as 22.22, write `classname="test"` for every case, so tests with one name in different suites shared a history. They now take the names of their suites, joined with dots as newer Node does.
  - **Two files of `node --test`.** A test outside any suite that failed in one file and passed in another was read as one test that passed on retry, and the run was stored as passed. They are now two results.
  - **PHPUnit messages.** The message was the name of the test, and the stack began with it, so failures with one cause each got a signature of their own. The message is now the assertion, such as `Failed asserting that 1 is identical to 0.`, and the stack begins there too.
  
  Tests stored with an absolute path keep their history: their next run is recognised as the same test in a new place. These start a new one: tests that were stored from several folders, tests with the same suite and name in two files of the same file name, and tests inside a suite of an older Node.
- ae0bff2: Notifications go to Microsoft Teams. Create a webhook with **Workflows** in the channel, then add a channel of kind **Microsoft Teams** on the Notifications page, or `kind: teams` in `flakemetry.yml`. Before, a Teams channel needed a relay of your own behind a signed webhook.
  
  - The message is a card with the event, its details and a button that opens the test or the suite. Test names and reasons are shown as they were written, so nothing in them turns into a link.
  - `kind: teams` in `flakemetry.yml` needs a server, a reporter and a CLI from this release. Older ones refuse the kind.

### Patch Changes

- 2ce9b07: `POST /v1/artifacts/presign` takes names of up to 1,024 characters. It answers `400` to a request with a longer one and says which artifact it was. Before, only the size of the whole request was limited.
  
  The reporters, the CLI and the GitHub Action ask with a short form of a longer name. The file is stored, and the test keeps the whole name. A stored file always had a short name, so the place of the files does not change.
  
  An older reporter that sends a longer name gets the `400` for that request. Its attachments are then not stored, and the results of the run still arrive.
- a092c95: `PUT /v1/codeowners` answers `400` with the reason when the file is not text in UTF-8, for example one that was saved as UTF-16. Before, it answered `500`. The stored file stays as it was.
- 98a45e3: A run that cannot be stored is refused with the reason. Before, the API answered `202` for a test or a run longer than 24.8 days, the worker could not store it, and the run was lost without a word. The same happened with a number over 2,147,483,647 in `attempt`, `prNumber`, `shardIndex` or `shardTotal`, with a date outside the years 1 to 9999, and over OTLP with a contract version, a time or an integer that cannot be read. Now the answer is `400` and names the field or the span. A step with no name, which OpenTelemetry allows, no longer loses the run.
  
  `flakemetry junit`, `allure` and `xcresult` end a run when its tests ended, not when the report is uploaded. So a report from last month is stored with the right duration, where before it was lost. A report sent to `POST /v1/ingest/junit` and one read by `flakemetry import` got a duration of 0 ms, and now get one from their tests too. Runs that are already stored keep the duration they have.
  
  The reporters send a duration that cannot be stored as 0 ms, so one broken clock does not cost the run. `@flakemetry/contracts` has the limit as `MAX_DURATION_MS`.
- 3dc2d2b: The read API takes each query parameter by the type that its contract gives it. Before, every value that looked like a number or like `true` was turned into one first, so `?branch=2024` and `?owner=true` got `400`, and `?since=2024` meant two seconds after the start of 1970. `since` and `until` take ISO timestamps, as documented; milliseconds no longer work. A parameter that is given twice gets `400` instead of `500`.
  
  An id of a run, a test or an execution that is not a UUID gets `404`. Before, it got `500`, or `400` for a test.
  
  Every `429` has a `Retry-After` header. Before, the read API, the tRPC API and the badges left it out.
  
  `/openapi.json` and the API reference list the parameters of each endpoint with their types. `@flakemetry/contracts` exports `restParameters`, which both are made from.
- b720e38: A retry sent over OTLP points at the attempt it repeats. Before, when tests ran in parallel, it could be stored as a retry of another test, because the server read the place of the attempt in the order the tests started and the reporter counted it in the order they ended.
  
  The reporters now send the place of every test in the run as `test.index`. The server also finds the right attempt for reporters that are already installed and do not send it, so updating the server alone is enough. Links that are already stored wrong stay as they are. No score and no page reads them, only the export does.
- b720e38: Runs whose commit is not known are no longer compared with one another as one commit. They are stored with the commit `0000000`, and the score took them all for the same code. A test that was green before a change and red after it looked like a flake: the same twelve runs scored 0.63 without commits and 0.23 with them. Now only the retries inside one such run count as results on one commit.
  
  Two more places made the same mistake. Bisect could say that a test failed on the same commit as its last green run, or name `0000000` as the commit that broke it. Now it leaves these runs out. And a failure that many tests shared was set aside because the test had passed in another run without a commit. Now such a failure counts.
  
  A test gets its new score the next time it runs. `@flakemetry/contracts` has the placeholder as `UNKNOWN_COMMIT`, with `isKnownCommit` to check for it.

## 1.2.0

### Minor Changes

- dd6d7b2: `distinctArtifactNames` gives the attachments of an execution names that stay different once they are stored, and `sanitizeObjectKeySegment` is the form a name takes in the store. The reference of `POST /v1/artifacts/presign` now says what the endpoint really answers.
- e4eb87d: A run sent over OTLP keeps the status its `test.run` span carries. `OK` is passed and `ERROR` is failed, whatever the test cases say, so a run that a retry rescued is no longer stored as failed. A run span with no status still takes it from the cases.

## 1.1.0

### Minor Changes

- 9dc9c98: `MAX_REQUEST_BYTES` is the size of a request body the server takes by default, and `MAX_SPANS_PER_TRACE` is how many spans it keeps for one trace. The values have not changed.
- 5e69149: `recordedRunSchema` describes a results file: one run of any length, in the shape of an ingest batch. The limits of a batch are exported as `MAX_EXECUTIONS_PER_BATCH`, `MIN_IDEMPOTENCY_KEY_LENGTH`, `MAX_IDEMPOTENCY_KEY_LENGTH` and `MAX_VARIANT_LENGTH`. What the server accepts has not changed.

### Patch Changes

- 4e997e7: `parseJunitXml` reads a JUnit report as the tools write it:
  
  - Suites inside suites are read at any depth, so a PHPUnit report is no longer empty. A case without a `classname` takes the names of its suites from the outermost in, `Cart > When empty`.
  - Empty fields get a default instead of a batch that the server refuses. That covers an empty `name`, `classname`, `file` and failure `message`, and a `time` too long to store.
  - A `timestamp` that cannot be read is skipped, and the run is dated by its upload.
  - Decimal and hexadecimal character references are decoded, also in attributes. A test stored before as `it&#39;s` is now `it's`. The server treats that as a rename, so in most cases the test keeps its history.
  
  Every other test keeps the identity it had. `junitIngestSchema` takes an idempotency key of at most 128 characters, the limit the server already had. `RestEndpoint` has an optional `errors`, the statuses an endpoint refuses with and why.

## 1.0.0

### Major Changes

- d3f1991: 1.0, with nothing to change on your side: this version makes no breaking change compared with the release before it. Options, environment variables, commands, exports, the Node version (22.15 or later) and the accepted test runner versions are the same.
  
  What changes is the promise. From here a breaking change to a package comes only in a new major version, and so does raising the minimum Node version or no longer accepting a test runner version. A range such as `^1.0.0` therefore takes new features and fixes and nothing that breaks. [Versions and compatibility](https://akogut.github.io/flakemetry/reference/versioning) says what counts as breaking for the packages, `flakemetry.yml`, the REST API, the OTLP conventions and the database.
  
  If your `package.json` has a 0.x range such as `^0.5.1`, change it to `^1.0.0`: a 0.x range never reaches 1.0.

## 0.9.0

### Minor Changes

- bffa17f: `flakemetry flaky --quarantined` asks the server for quarantined tests only, so `--limit` counts quarantined tests instead of cutting the board first and filtering what is left. `flakyBoardInputSchema` takes an optional `quarantinedOnly`, which `/v1/flaky` reads as a query parameter and which wins over `includeQuarantined=false`. Against a server older than this the CLI still filters the page it gets, as before. Each row of the table now ends with the test's id, the one `flakemetry quarantine` takes, and an empty `--quarantined` list says "No quarantined tests.". `--json` output is unchanged.
- 8c32aa8: `GET /v1/token` tells a token which scopes it carries, as `{ scopes }` and nothing else. Any valid token may call it, so it answers `401` or `429` but never `403`, and a token with no stored scopes gets `["ingest"]`, the rule every other route already applies. `REST_ENDPOINTS` lists it as the first `any-token` endpoint, which now reads "any project token, whatever its scopes". `flakemetry doctor` asks it and prints one check per scope instead of guessing from one query: a missing `ingest` or `read` scope is a warning that uploads or queries will be refused, and a missing `quarantine` scope is not a warning, since only `flakemetry quarantine` needs it. A read-only or quarantine-only token is no longer told that uploads will work. Against a server without the endpoint `doctor` falls back to the query it made before, whose warning now says the server cannot tell whether uploads are allowed. A rejected token still exits `1`, and a missing scope still exits `0`.
- 851ae3e: A JUnit report now keeps the attempts of a retried test. Surefire's and Failsafe's `<flakyFailure>`, `<flakyError>`, `<rerunFailure>` and `<rerunError>` become failed attempts, and a `<testcase>` repeated after a failure (Gradle's test-retry plugin, `gotestsum --rerun-fails`) becomes the next attempt, each with its `attempt` number and a `retryOfIndex` that points at the first. A pass after a failure is recorded as `flaky`. Three things change for reports that carry retries: one whose rerun passed uploads as a passed run, where the repeated testcase used to make it failed; a Surefire flaky test, which uploaded as a plain pass, shows its failed attempts; and a retried test adds one execution per attempt to the run. A report with no retries reads as before.
- 08de3ca: `OTLP_GRPC` names the gRPC method the API serves for OTLP traces, `/opentelemetry.proto.collector.trace.v1.TraceService/Export`, and the port OTLP/gRPC uses by convention, `4317`. The `/v1/traces` entry in `REST_ENDPOINTS` says the same service is served over gRPC, and the API reference describes it.

## 0.8.0

### Minor Changes

- 47937b0: `groupOtlpSpansByTrace` splits an OTLP request into its traces, `otlpTraceProblem` reports the first span of a trace that cannot map, and `assembleOtlpTrace` and `assembleOtlpRun` put the spans of one trace, from however many requests, back together in the order a batch span processor exports them and map them into a run batch. `SPAN_ATTR.traceSpanCount` names `flakemetry.trace.span_count`, the number of spans a `test.run` span says its trace holds, which `declaredSpanCount` reads.

## 0.7.0

### Minor Changes

- 9b59216: `OTLP_CONTENT_TYPES` names the two OTLP/HTTP encodings `/v1/traces` takes, JSON and binary protobuf. A REST endpoint can list the other content types its body may come in under `request.alsoAccepts`, and the OpenAPI document and the API reference describe each of them. The `/v1/traces` entry now says it answers `200` with an `ExportTraceServiceResponse`, which it always did, rather than `202`.
- 9b5fce1: A run has a page of its own in the dashboard, and `GET /v1/runs/{id}` returns what that page needs. A run carries `ciRunId`, `shardIndex` and `shardTotal`, and `ciRunUrl`, a link to its GitHub Actions run when the project has a GitHub repository. Each execution carries `startedAt`, `hasSpans`, and `setAside`, which is `mass` or `shared` when scoring leaves the failure out of its test's score. A run's `counts` are now the counts the run stored when it was ingested, the same numbers `GET /v1/runs` lists, so the two agree after retention has removed some of its executions. `@flakemetry/core` exports `SET_ASIDE_REASON`, the code and wording of each reason a failure is set aside.

## 0.6.0

### Minor Changes

- d6be269: A root-cause analysis now outlives the failure it was written for. `executionId` on an RCA report is `null` when retention has pruned that failure, and a repeat failure that shares its error signature still gets the report back from `GET /v1/executions/:executionId/rca`. `KNOWN_ISSUE_MODEL` names the `llmModel` of an explanation taken from a known issue rather than from a language model.
- c904d7b: `scoreBand(score, flakyThreshold)` says where a flaky score stands against a project's quarantine bar: `below` under half of the bar, `approaching` from half of it, and `reached` at or above it. The dashboard colours a score by its band, so a score below the bar no longer reads as healthy and the colour moves when a project changes its bar.

### Patch Changes

- 56bc190: The CLI now says when `flakemetry.yml` sets a key that takes no effect. Only `endpoint` and `notifications.channels` are used from the file. `project`, `flaky`, `quarantine`, `ai`, `ignore` and `retention` still validate but never reach the server, so anyone who can push cannot change scoring or quarantine for the whole project. Every command that reads the file names those keys once on stderr and says where each setting lives instead: the Policy page and its `FLAKEMETRY_*` variable. `ignore` has no equivalent. `flakemetry doctor` lists them as a warning without changing its exit code. `flakemetry config` prints only the values in force, and with `--json` it lists the rest under `withoutEffect`. The schema describes those keys as having no effect, and `configKeysWithoutEffect` returns the ones a file sets.

## 0.5.0

### Minor Changes

- a39cda2: Query results say more about what is actually known. A run list item carries `durationEstimated`, set when `durationMs` was added up from test durations because the report recorded no run time. A test history point carries `durationKnown`, `hasSpans` and `hasArtifacts`, so a page can leave out a trace link with nothing behind it and tell a duration that was never measured from a 0ms test. A stitch carries `runStartedAt`, the time of the run it happened in.
- 52c2efa: Test health no longer calls a project free of flakes because nothing reached the quarantine bar. `health.metrics` adds `passedOnRetry`, the tests that failed and then passed on a retry, per week and in total, and `highestScore`. Scores, health events and trend rows are now dated from a test's newest execution rather than the time of processing, so replaying or importing old results gives real history. The model version moves to `0.4.0`, and existing scores change the next time a test runs.
- be44ef1: New `flakemetry allure` and `flakemetry xcresult` commands upload Allure results and the JSON from `xcresulttool`. Unlike JUnit, both keep every attempt, so a test that failed and then passed on retry is recorded as flaky.
- e537939: Node 22.15 or later is now required, and each package declares it in `engines`. `@flakemetry/sdk` moves to OpenTelemetry 3, which needs that Node and `@opentelemetry/api` 1.10; the reporters are tested on Node 22.15 exactly.
- d067b41: A run that fails before any test executes is no longer invisible. `flakemetry run` reports a failed run with no tests when the command fails without writing results, and still exits with the command's code. A run now also records its variant from `FLAKEMETRY_VARIANT`.
- 8266a7b: A test's browser, platform or target is now part of its identity. Playwright records the project as the variant when a config has more than one, and `FLAKEMETRY_VARIANT` or `flakemetry import --variant` sets it for any other runner, so a test that always fails on one browser no longer reads as flaky everywhere. A single-project config keeps its identities and history. Parameters now travel over OTLP too, which they did not before, so both transports produce the same identity.

### Patch Changes

- cd650e8: `flakemetry allure` records a test that never ran because a hook failed as skipped instead of failed, so the pass when its spec file is retried is no longer called flaky. Hooks with an empty history id are no longer treated as retries of each other.
- 29227ef: A JUnit `classname` that is already a path, which is what Vitest writes, is kept as a path instead of having its dots turned into slashes.
- 2621169: Jobs of a CI matrix no longer lose their results. Reporters add a digest of the results to the idempotency key, so jobs that share a CI run id get their own key and their artifacts no longer overwrite each other. `flakemetry upload`, `flakemetry junit` and `flakemetry import` now say when the server already had a run, instead of reporting it as uploaded.
- 3b96511: A run imported from Allure or `xcresulttool` is no longer marked failed when a retry recovered its only failure.

## 0.4.0

### Minor Changes

- 4667bbd: Node 22.12 or later is now required, and each package declares it in `engines`. Node 20 reached end-of-life in April 2026; the reporters are tested on Node 22.12 exactly.

## 0.3.0

### Minor Changes

- 9cf5e92: Plugin API version 1: `FlakemetryPlugin`, `definePlugin`, `validatePlugin` and the schemas for plugin signals and parsed reports. An `analyze` hook raises signals on tests after each run, and a `parse` hook teaches the API a new report format at `POST /v1/ingest/plugin/:name`.
- cd50173: The daily LLM token budget is now a per-project policy field. It was read only from the environment, so `ai.dailyTokenBudget` in a project's `flakemetry.yml` was documented, validated and ignored — one instance could have exactly one budget.
- cd52503: Two policy fields cap what a project stores: `storageMaxExecutions` (raw executions) and `storageMaxArtifactMb` (artifact storage), with `FLAKEMETRY_STORAGE_MAX_EXECUTIONS` and `FLAKEMETRY_STORAGE_MAX_ARTIFACT_MB` as the environment tier. `0` means no cap.
- eae093b: Move to zod 4. The validation shape on the wire is unchanged — `{ error, issues: [{ path, message }] }` — but the messages are more specific: an invalid commit sha now reports the pattern it had to match instead of a bare "Invalid".

  `zod-to-json-schema` is gone; zod 4 generates JSON Schema itself, which the OpenAPI document and the API reference now use.

### Patch Changes

- 63cd348: `ai_budget_spent` is now a valid event in a `flakemetry.yml` notification channel. Before this, listing it failed validation, and that one invalid entry stopped every channel in the file from syncing.
- 49cb6b1: Dependency updates: OpenTelemetry 2.11 / 0.222 in the SDK, zod 4.6 in the contracts, and newer `yaml` and `fast-xml-parser` in the CLI.
- 674ddb3: A policy environment variable that is not a valid value for its field is now ignored instead of becoming `NaN`. `FLAKEMETRY_AI_DAILY_TOKEN_BUDGET=200k` used to remove the AI spending cap altogether; it now leaves the project's own setting in charge. The same check applies to every numeric policy variable and uses the ranges the Policy page accepts. `POLICY_ENV_VARIABLES` lists them.
- 2682df5: TypeScript projects that load these packages with `require` now get CommonJS type declarations. Every package pointed both `import` and `require` at the ESM declaration file, so under `moduleResolution: node16` a CommonJS consumer got types describing an ES module ("masquerading as ESM"). The files that run are unchanged.

## 0.2.1

### Patch Changes

- 09519db: `/openapi.json` now describes the whole API rather than the read half. It was generated from the read-route table, so ingestion, the quality gate, artifact presigning and quarantine were invisible to anything generating a client — with nothing in the document to say a client was seeing a fraction of it. Request bodies are now included, generated from the same zod schemas the endpoints validate against.
- a04f9f7: Stop a broken `flakemetry.yml` from failing a build, and make the tracker's environment settings work.

  `flakemetry run` resolved the config before spawning the wrapped command, so an invalid config file raised and the test suite never ran — the wrapper exists precisely so that Flakemetry cannot fail a build. It now warns and carries on. Config errors also arrive as a diagnosis rather than a Node stack trace.

  `FLAKEMETRY_TRACKER_ENABLED`, `FLAKEMETRY_TRACKER_AFTER_DAYS` and `FLAKEMETRY_TRACKER_RECOVERY_DAYS` were documented, passed through both compose files, and read by nothing. They now reach the policy layer like every other setting.

## 0.2.0

### Minor Changes

- 6c2680d: Add the `quarantine` token scope and `flakemetry quarantine`.

  `TOKEN_SCOPES` gains a third entry alongside `ingest` and `read`. It is separate because it is the one call that can stop a failing test from blocking a build, and that should be granted deliberately rather than arriving with the ability to read. Anything narrowing a `TokenScope` union will see the new member.

  `flakemetry quarantine <testId>` holds a test in or out of quarantine by hand, and `--auto` hands it back to the scorer. A decision made this way is not overwritten on the next run.

## 0.1.0

### Minor Changes

- b2a2d3d: First public release of the Flakemetry packages: the OpenTelemetry SDK and Playwright reporter for shipping tests as traces, the shared zod contracts and identity/scoring core, and the `flakemetry` CLI.
