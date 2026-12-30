# @flakemetry/cli

## 1.6.3

### Patch Changes

- 805dbb7: A file in a hidden folder is neither uploaded nor copied into the HTML report, as a hidden file was not
  before. The folders a test runner writes to stay allowed: `.playwright`, `.vitest` and
  `.vitest-attachments`.
- 805dbb7: Every command prints the name of a test, a file, a suite or an error as plain text on one line. Line
  breaks and tabs in it become spaces, control characters a `�`, and what a CI would read as a command of
  its own (`::name::`, `##[name]`, `##vso[name]`) is written apart. `--json` still gives the exact values.
- Updated dependencies [d108850]
- Updated dependencies [d108850]
- Updated dependencies [d7b23f0]
- Updated dependencies [d108850]
  - @flakemetry/core@1.6.0
  - @flakemetry/contracts@1.6.2
  - @flakemetry/html-reporter@0.1.2
  - @flakemetry/sdk@1.4.5

## 1.6.2

### Patch Changes

- 0bd3701: `flaky`, `gate`, `quarantine` and `doctor` keep the path of `FLAKEMETRY_ENDPOINT`. With an endpoint like `https://tools.example.com/flakemetry` the uploads worked, while these commands asked `https://tools.example.com`. `doctor` also says so when the endpoint is not an http or https address.
- 47ce69b: `flakemetry report` and `flakemetry discord` read a results file with more than 100,000 tests. Before, they stopped with `Maximum call stack size exceeded`.
  
  When attached files are outside the workspace, `flakemetry report` says how many it did not copy, and the report gives the reason.
- 6cc9e5f: `flakemetry report` and `flakemetry discord` say that a run did not pass when its results file has a name such as `results-1-4.json` or `results-2026-12-28.json`. Before, such a file was taken for one of a WebdriverIO worker, and a run that failed only because of flaky tests was shown as passed.
  
  `flakemetry report --history` counts earlier runs as they were. Results without a CI run id in files named by date or build number are runs of their own, shards without one are joined, and JUnit files of one run count once however many suites or folders they are in. JUnit files beside reporter files are read, as the guide shows. A run that lies in its own history is not counted, and a test that a suite has twice does not get the results of the other one.
  
  Paths in JUnit XML are taken from the folder the command runs in, and earlier results from another checkout are matched too.
- Updated dependencies [76c2eb1]
- Updated dependencies [47ce69b]
- Updated dependencies [6cc9e5f]
- Updated dependencies [34203b5]
- Updated dependencies [e7ccb12]
- Updated dependencies [cc29e29]
- Updated dependencies [0c5b5dd]
- Updated dependencies [fe71b95]
- Updated dependencies [ec6cdc7]
  - @flakemetry/core@1.5.1
  - @flakemetry/html-reporter@0.1.1
  - @flakemetry/contracts@1.6.1
  - @flakemetry/sdk@1.4.4

## 1.6.1

### Patch Changes

- f3483d9: `flakemetry report --history` puts JUnit XML and `xcresulttool` JSON into the run they came from when each earlier run has a folder of its own with a reporter file in it. Before, every such file counted as one more run, so the other suites seemed to have missed it, and `xcresulttool` files, which have no date, were left out.

## 1.6.0

### Minor Changes

- 575117f: `flakemetry report` reads the result files of one run and writes an interactive HTML report that opens with no server. It merges shards, browsers and suites, reads what the reporters write, JUnit XML and `xcresulttool` JSON, and with `--history` shows how each test did in earlier runs.

### Patch Changes

- Updated dependencies [575117f]
- Updated dependencies [575117f]
  - @flakemetry/html-reporter@0.1.0
  - @flakemetry/core@1.5.0
  - @flakemetry/sdk@1.4.3

## 1.5.1

### Patch Changes

- b1a1fe5: `flakemetry run` gives the wrapped command its arguments unchanged. Before, `flakemetry run -- npm test -- --grep login` tried to start `--grep` and ended with 127, and `flakemetry run npm test -- --grep login` lost the `--`. An empty argument was lost too.
  
  `flakemetry run` passes SIGTERM, SIGINT and SIGHUP on to the command, waits for it, uploads the results it wrote and exits with 143, 130 or 129. Before, a cancelled CI job left the tests running on their own, and their results were not uploaded. A command that is still running after 10 seconds is killed.
  
  `flakemetry gate`, `flaky` and `quarantine` wait 30 seconds for an answer, and `gate` stops asking after three requests without one. Before, a server that accepted the connection and never answered held the job for up to 50 minutes. An endpoint without `https://` gives one line that says so instead of a stack trace, and `gate` then exits `0` unless `--fail-on-error` is set.
  
  `flakemetry flaky` and `quarantine` exit `1` when the answer does not come from Flakemetry, such as the login page of a proxy. Before, they said "No flaky tests." and "handed back to the scorer".
- ac035b6: A run sent over OTLP counts as delivered only when the answer is one an OTLP receiver gives: `{}`, a `partialSuccess`, protobuf or an empty body. Before, any answer with the status 200 counted. With a proxy that redirects to its login page, the reporter said nothing, the run was lost, and the runs kept in `FLAKEMETRY_BUFFER_DIR` were deleted. Now the run is sent as JSON, one line on stderr says why, and a run that could not be sent stays in the directory or is added to it.
  
  A run can be kept in `FLAKEMETRY_BUFFER_DIR` whatever `FLAKEMETRY_IDEMPOTENCY_KEY` holds. Before, a key with a `/`, such as `acme/shop-42`, could not be written to disk. The key itself is sent unchanged, and files from an earlier version are still sent.
- Updated dependencies [ac035b6]
  - @flakemetry/sdk@1.4.2

## 1.5.0

### Minor Changes

- db1257b: `flakemetry discord` says why a flaky test failed: the error of its first failed try stands next to its name. Before, the message had only the name, and the reason was in the artifacts of the run.
  
  A failed test whose tries failed for different reasons has the first one too, as `first try: …`. The last error, which the message groups by, is often only a result of the first. When there is little room, the errors get shorter before a test is left out.

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0
  - @flakemetry/core@1.4.0
  - @flakemetry/sdk@1.4.1

## 1.4.0

### Minor Changes

- aa966e3: `flakemetry flaky` leaves out the tests that never failed and never needed a retry, as the flaky board does. In a new project they were most of the list. `--all` shows them too.
  
  `GET /v1/flaky` has a new parameter for it, `withSignalOnly=true`, which works before `limit`. Without it the answer is the same as before.

### Patch Changes

- 20364c9: The parameters of a test stand next to its title in the pull request comment, the comment of the quality gate, `flakemetry gate`, `flakemetry flaky`, `flakemetry discord`, the messages to chats and the issues of the tracker: `test_login · browser="firefox"`. Only a parameter called `variant` did, so when a parametrised test failed for two values there were two rows that looked the same.
  
  `params` is a new field of a test in `GET /v1/runs/summary`, `/v1/runs/gate`, `/v1/runs/{runId}`, `/v1/tests/{testIdentityId}` and `/v1/flaky`. `variant` stays.
- Updated dependencies [dd131b0]
- Updated dependencies [e4a724e]
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/sdk@1.4.0
  - @flakemetry/core@1.3.2
  - @flakemetry/contracts@1.5.0

## 1.3.1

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
- Updated dependencies [e3598c9]
  - @flakemetry/contracts@1.4.0
  - @flakemetry/sdk@1.3.2
  - @flakemetry/core@1.3.1

## 1.3.0

### Minor Changes

- 6136295: Tests from PHPUnit and `node --test` reports are known by the right name, and a PHPUnit failure by its assertion.
  
  - **Paths.** Both tools write absolute paths, so a test was another test on every machine with another folder. `flakemetry junit` and `flakemetry import` now take the folder they run in off the paths. `--root-dir` names another folder, such as the one in a container or on CI. `POST /v1/ingest/junit` cannot know the folder and stores the paths as you send them.
  - **Suites of `node --test`.** Older versions of Node, such as 22.22, write `classname="test"` for every case, so tests with one name in different suites shared a history. They now take the names of their suites, joined with dots as newer Node does.
  - **Two files of `node --test`.** A test outside any suite that failed in one file and passed in another was read as one test that passed on retry, and the run was stored as passed. They are now two results.
  - **PHPUnit messages.** The message was the name of the test, and the stack began with it, so failures with one cause each got a signature of their own. The message is now the assertion, such as `Failed asserting that 1 is identical to 0.`, and the stack begins there too.
  
  Tests stored with an absolute path keep their history: their next run is recognised as the same test in a new place. These start a new one: tests that were stored from several folders, tests with the same suite and name in two files of the same file name, and tests inside a suite of an older Node.

### Patch Changes

- e94af02: `flakemetry run` starts commands with cross-spawn 8. On Windows a batch file, such as `npx.cmd`, no longer prints the commands it runs.
  
  The api takes the patched `@fastify/proxy-addr` 5.1.3. An IPv6 address with a zone in `FLAKEMETRY_TRUST_PROXY` trusts that zone only.
- 2046cce: The quality gate and the pull request comment wait for the whole commit. Before, both took the first run they found. When one shard of two was processed and the other was still in the queue, the gate passed with `0 new failure(s)`, also when the second shard had a new failure.
  
  Now `GET /v1/runs/gate` and `GET /v1/runs/summary` say what of the commit is still to come: how many batches are in the queue, which shards of a sharded run have not arrived, and how many batches could not be processed. `flakemetry gate` and the two GitHub Actions ask again while something is to come, up to their `retries`. When something is still missing at the end, the gate is `incomplete` and not `passed`, the comment names what is missing, and the commit status is `pending`.
  
  `flakemetry gate` exits `0` on an incomplete gate, as it does when no run is found, and `1` with `--fail-on-error`. A failure that blocks exits `1` without the rest. A suite without shards waits only for its own results. An older CLI works with the new server as before, and the new CLI takes the first verdict of an older server.
  
  The shards of a run without a CI run id, such as one started on a laptop, are now read together. Before, only the last one counted.
  
  The new migration adds five empty columns and an index to `ingestion_job`. Batches that were in the queue before the upgrade are not counted.
- 98a45e3: A run that cannot be stored is refused with the reason. Before, the API answered `202` for a test or a run longer than 24.8 days, the worker could not store it, and the run was lost without a word. The same happened with a number over 2,147,483,647 in `attempt`, `prNumber`, `shardIndex` or `shardTotal`, with a date outside the years 1 to 9999, and over OTLP with a contract version, a time or an integer that cannot be read. Now the answer is `400` and names the field or the span. A step with no name, which OpenTelemetry allows, no longer loses the run.
  
  `flakemetry junit`, `allure` and `xcresult` end a run when its tests ended, not when the report is uploaded. So a report from last month is stored with the right duration, where before it was lost. A report sent to `POST /v1/ingest/junit` and one read by `flakemetry import` got a duration of 0 ms, and now get one from their tests too. Runs that are already stored keep the duration they have.
  
  The reporters send a duration that cannot be stored as 0 ms, so one broken clock does not cost the run. `@flakemetry/contracts` has the limit as `MAX_DURATION_MS`.
- 967d549: More kinds of credentials are taken out of an error before it is stored, sent to a model or posted to Discord. Before, these stayed as they were: `AWS_SECRET_ACCESS_KEY=…`, OpenAI project keys, Slack tokens, fine-grained GitHub tokens, GitLab tokens, a password in a URL without a user, and `Authorization: Basic …`. Now they go, and so does the value of any name that ends in `SECRET`, `KEY`, `TOKEN` or `PASSWORD` and is followed by `=` or `:`. A quoted value goes as a whole, where before only its first word did.
  
  Less of the ordinary text is cut. `token: undefined` and `password: must be at least 8 characters` stay as they are now, and names such as `primaryKey` and `cacheKey` do not count.
  
  An error whose cleaned text changes gets a new signature once. Its next failure then starts a new group and may be analysed again. Errors that are already stored are not cleaned again.
  
  A very long word in an error no longer holds up the worker. Before, the time grew with the square of its length.
- 07205ae: A private key in an error is taken out before the error is stored, sent to a model or posted to a chat: PKCS #8, RSA, EC, OpenSSH and PGP keys, in plain text and in JSON, also when the text was cut off before the key ends. Public keys and certificates stay.
- 98a45e3: A refused upload says why. The line on stderr was `upload skipped (status 400)`, and the reason had to be looked up with `curl`. Now it has the error and the first field that is wrong, cut to one line: `upload skipped (status 400: invalid_payload: executions.0.durationMs: a duration can be at most 2147483647 ms, about 24.8 days)`. The reporters, the CLI, the GitHub Action and the pytest plugin all do this, for the run, the artifacts, CODEOWNERS and the notification routing.
  
  An answer that is not from Flakemetry, such as the page of a proxy, leaves the status alone. One that is huge or never ends is given up after 1 MB or 2 seconds. Before, it could hold the end of the test run until the timeout.
  
  The token of the project is never printed. Before, a token with a line break inside was shown whole in the error.
- ca5aa7c: Refusals that were silent give their reason.
  
  - The server can take a run over OTLP and refuse some of its spans, for example when a trace is over the limit. The reporters did not look at that answer. They print one line now, with the number of spans and the reason. The exit code of the tests does not change.
  - `flakemetry gate`, `flakemetry flaky` and `flakemetry quarantine` say what the server wrote, and not only the status.
- 38098f9: A basic login is taken out of an error also when the word `basic` stands before it twice, as in `password: basic Basic dXNlcjpwYXNz`. An error that is read back from the database and scrubbed again stays as it is, so it keeps its signature.
- Updated dependencies [2ce9b07]
- Updated dependencies [a092c95]
- Updated dependencies [6136295]
- Updated dependencies [98a45e3]
- Updated dependencies [967d549]
- Updated dependencies [6cbe4c3]
- Updated dependencies [6a3c9b2]
- Updated dependencies [07205ae]
- Updated dependencies [98a45e3]
- Updated dependencies [ca5aa7c]
- Updated dependencies [3dc2d2b]
- Updated dependencies [b720e38]
- Updated dependencies [38098f9]
- Updated dependencies [ae0bff2]
- Updated dependencies [b720e38]
- Updated dependencies [bd1be36]
  - @flakemetry/contracts@1.3.0
  - @flakemetry/sdk@1.3.1
  - @flakemetry/core@1.3.0

## 1.2.2

### Patch Changes

- dd6d7b2: `flakemetry upload` sends every attachment of a test, also when several have the same name. Before, the first was uploaded twice and the others never. An attachment the reporter has already sent is no longer overwritten by another one with its name. The GitHub Action does the same.
- Updated dependencies [dd6d7b2]
- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [e4eb87d]
- Updated dependencies [403ede2]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/sdk@1.3.0
  - @flakemetry/core@1.2.0

## 1.2.1

### Patch Changes

- 4e997e7: `flakemetry junit` uploads pytest reports with a collection error and PHPUnit reports, which nest their suites. A report that cannot be stored is one line on stderr instead of a stack trace. The command then exits `0`, or `1` with `--fail-on-error`. `allure` and `xcresult` do the same.
  
  `flakemetry import` sends the good reports when one of them is bad and names each bad one in one line. A missing directory or a broken manifest is one line too.
- 54abcb3: `flakemetry run` says why a command did not start, such as `could not start "no-such-cmd" — command not found`. A file that may not be executed now ends with exit code 126. On Windows the command can be `npx`, `pnpm` or any other `.cmd` file.
- 5e69149: `flakemetry upload`, `junit`, `allure`, `xcresult` and `import` send a run of more than 5,000 executions in parts of one CI run instead of refusing it, and `flakemetry discord` reads such a results file. For `junit`, `allure` and `xcresult` a commit that is not a SHA counts as missing, with one line on stderr, and no longer stops the upload.
- Updated dependencies [5e69149]
- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/sdk@1.2.0
  - @flakemetry/contracts@1.1.0
  - @flakemetry/core@1.1.1

## 1.2.0

### Minor Changes

- 3424a7c: `flakemetry upload` and `flakemetry run` send the screenshots, videos and traces a results file names, and not only the results. The file now records the directory its artifact paths start from, and the artifacts a reporter has already sent. A run with more than 200 artifacts is sent in several requests instead of losing all of them, a file that cannot be sent no longer stops the others, and a run sent with the `json` transport keeps the link to its artifacts.
- 3424a7c: `flakemetry run` works without `FLAKEMETRY_OUTPUT_FILE`. It gives the reporter a temporary results file, so a failing suite no longer adds a second run, failed and without tests, and `--endpoint` and `--token` are enough to send the results. It uploads only files the command wrote, so results left by an earlier command are not sent again, and it uploads the file of every WebdriverIO worker.

### Patch Changes

- Updated dependencies [3424a7c]
  - @flakemetry/sdk@1.1.0

## 1.1.0

### Minor Changes

- 61ada4b: `flakemetry discord` reads the result files of one run and posts one message about it to Discord, with no Flakemetry server. It takes the files the reporters write, JUnit XML and the output of `xcresulttool get test-results tests`, as arguments or as `--suite "<name>=<file, folder or glob>"`, which can be repeated. The message has a line per suite, the failed tests grouped by the first line of their error, the flaky tests, and links to the run, the commit and, with `--history-url`, the history. A suite with no results turns it red. Test names and errors are scrubbed of secrets and personal data, and nothing in the message can ping anyone. The webhook comes only from `FLAKEMETRY_DISCORD_WEBHOOK`; without it the command prints one line and exits `0`. `--only-failures` posts only when something needs a look, `--dry-run` prints the message and sends nothing, and `--fail-on-error` exits `1` when the message could not be sent.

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

## 0.5.1

### Patch Changes

- 7440f52: The README says `npx @flakemetry/cli <command>`. It said `npx flakemetry`, which works only where the CLI is already installed: anywhere else npx looks for a package called `flakemetry`, and that is not this one.

## 0.5.0

### Minor Changes

- bffa17f: `flakemetry flaky --quarantined` asks the server for quarantined tests only, so `--limit` counts quarantined tests instead of cutting the board first and filtering what is left. `flakyBoardInputSchema` takes an optional `quarantinedOnly`, which `/v1/flaky` reads as a query parameter and which wins over `includeQuarantined=false`. Against a server older than this the CLI still filters the page it gets, as before. Each row of the table now ends with the test's id, the one `flakemetry quarantine` takes, and an empty `--quarantined` list says "No quarantined tests.". `--json` output is unchanged.
- e04df4d: `flakemetry gate` asks `GET /v1/runs/gate` for the verdict of a commit against a base branch, the one the gate action reads, so a pipeline outside GitHub Actions can fail a build on a new failure. It exits `1` when the gate blocks and `0` when it passes. `--commit` falls back to `FLAKEMETRY_COMMIT_SHA` and then to the commit the detected CI provider names, `--base` to `FLAKEMETRY_BASE_BRANCH`, and `--strictness` (`off`, `new` or `any`, default `new`) is checked before any request. While the run is not processed it asks again, up to `--retries` times (default 10), 3 seconds apart. `--markdown` prints the comment the server rendered and `--json` the gate object. Without a verdict (no endpoint or token, no commit or base branch, a run not processed in time, a refused token or a server error) it prints one line on stderr and exits `0`, or `1` with `--fail-on-error`.
- 8c32aa8: `GET /v1/token` tells a token which scopes it carries, as `{ scopes }` and nothing else. Any valid token may call it, so it answers `401` or `429` but never `403`, and a token with no stored scopes gets `["ingest"]`, the rule every other route already applies. `REST_ENDPOINTS` lists it as the first `any-token` endpoint, which now reads "any project token, whatever its scopes". `flakemetry doctor` asks it and prints one check per scope instead of guessing from one query: a missing `ingest` or `read` scope is a warning that uploads or queries will be refused, and a missing `quarantine` scope is not a warning, since only `flakemetry quarantine` needs it. A read-only or quarantine-only token is no longer told that uploads will work. Against a server without the endpoint `doctor` falls back to the query it made before, whose warning now says the server cannot tell whether uploads are allowed. A rejected token still exits `1`, and a missing scope still exits `0`.
- 851ae3e: A JUnit report now keeps the attempts of a retried test. Surefire's and Failsafe's `<flakyFailure>`, `<flakyError>`, `<rerunFailure>` and `<rerunError>` become failed attempts, and a `<testcase>` repeated after a failure (Gradle's test-retry plugin, `gotestsum --rerun-fails`) becomes the next attempt, each with its `attempt` number and a `retryOfIndex` that points at the first. A pass after a failure is recorded as `flaky`. Three things change for reports that carry retries: one whose rerun passed uploads as a passed run, where the repeated testcase used to make it failed; a Surefire flaky test, which uploaded as a plain pass, shows its failed attempts; and a retried test adds one execution per attempt to the run. A report with no retries reads as before.

### Patch Changes

- cedb52b: The README npm shows now describes the CLI that ships: every command with one example, in three groups (sending results, reading and acting, checking the setup), the token scope each needs, and the two promises about exit codes. It listed only `flakemetry config` and called the command surface "intentionally small". A test now fails when a registered command is named in neither the README nor the CLI guide.
- 8840ad8: `flakemetry doctor` falls back to its old query only when the server has no `GET /v1/token`, which is a `404`. Any other answer it cannot use (a `429`, a `5xx`, another status, a body that lists no scopes) or a network error is now one `token scopes` warning that says the scopes could not be read and why, where it used to run the old query and could print that the server cannot say whether uploads are allowed. The three requests `doctor` makes each give up after 10 seconds, so a server that never answers no longer hangs it; a timeout is reported like any other network error.
- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/sdk@0.5.1

## 0.4.3

### Patch Changes

- Updated dependencies [47937b0]
- Updated dependencies [47937b0]
  - @flakemetry/sdk@0.5.0
  - @flakemetry/contracts@0.8.0

## 0.4.2

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/sdk@0.4.2

## 0.4.1

### Patch Changes

- 56bc190: The CLI now says when `flakemetry.yml` sets a key that takes no effect. Only `endpoint` and `notifications.channels` are used from the file. `project`, `flaky`, `quarantine`, `ai`, `ignore` and `retention` still validate but never reach the server, so anyone who can push cannot change scoring or quarantine for the whole project. Every command that reads the file names those keys once on stderr and says where each setting lives instead: the Policy page and its `FLAKEMETRY_*` variable. `ignore` has no equivalent. `flakemetry doctor` lists them as a warning without changing its exit code. `flakemetry config` prints only the values in force, and with `--json` it lists the rest under `withoutEffect`. The schema describes those keys as having no effect, and `configKeysWithoutEffect` returns the ones a file sets.
- 0b4dd81: A `flakemetry.yml` that is not valid YAML is now a diagnosis instead of a crash. A tab in the indentation, an unclosed quote or a duplicate key used to print a `YAMLParseError` stack trace and exit 7. The CLI now names the file and the line and column of each problem, with no stack, and exits 1, the same as for a file that does not validate. An unclosed quote is pointed at where it opens rather than at the end of the file, and a file that cannot be read at all is named too. `flakemetry doctor` reports a file that does not parse or validate as a failed `config` check and still runs the other checks. `flakemetry run` still names the problem, runs the command and exits with its code.
- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
- Updated dependencies [13a3128]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/sdk@0.4.1

## 0.4.0

### Minor Changes

- be44ef1: New `flakemetry allure` and `flakemetry xcresult` commands upload Allure results and the JSON from `xcresulttool`. Unlike JUnit, both keep every attempt, so a test that failed and then passed on retry is recorded as flaky.
- e537939: Node 22.15 or later is now required, and each package declares it in `engines`. `@flakemetry/sdk` moves to OpenTelemetry 3, which needs that Node and `@opentelemetry/api` 1.10; the reporters are tested on Node 22.15 exactly.
- d067b41: A run that fails before any test executes is no longer invisible. `flakemetry run` reports a failed run with no tests when the command fails without writing results, and still exits with the command's code. A run now also records its variant from `FLAKEMETRY_VARIANT`.
- 8266a7b: A test's browser, platform or target is now part of its identity. Playwright records the project as the variant when a config has more than one, and `FLAKEMETRY_VARIANT` or `flakemetry import --variant` sets it for any other runner, so a test that always fails on one browser no longer reads as flaky everywhere. A single-project config keeps its identities and history. Parameters now travel over OTLP too, which they did not before, so both transports produce the same identity.

### Patch Changes

- cd650e8: `flakemetry allure` records a test that never ran because a hook failed as skipped instead of failed, so the pass when its spec file is retried is no longer called flaky. Hooks with an empty history id are no longer treated as retries of each other.
- 2621169: Jobs of a CI matrix no longer lose their results. Reporters add a digest of the results to the idempotency key, so jobs that share a CI run id get their own key and their artifacts no longer overwrite each other. `flakemetry upload`, `flakemetry junit` and `flakemetry import` now say when the server already had a run, instead of reporting it as uploaded.
- 3b96511: A run imported from Allure or `xcresulttool` is no longer marked failed when a retry recovered its only failure.
- Updated dependencies [cd650e8]
- Updated dependencies [a39cda2]
- Updated dependencies [52c2efa]
- Updated dependencies [be44ef1]
- Updated dependencies [29227ef]
- Updated dependencies [2621169]
- Updated dependencies [e537939]
- Updated dependencies [3b96511]
- Updated dependencies [d067b41]
- Updated dependencies [8266a7b]
  - @flakemetry/contracts@0.5.0
  - @flakemetry/sdk@0.4.0

## 0.3.0

### Minor Changes

- 4667bbd: Node 22.12 or later is now required, and each package declares it in `engines`. Node 20 reached end-of-life in April 2026; the reporters are tested on Node 22.12 exactly.

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/sdk@0.3.0

## 0.2.2

### Patch Changes

- 9ea296a: `flakemetry --version` reported `0.0.0` regardless of the installed version. It now reports the real one, baked in at build time — the version is the first thing anyone is asked for in a bug report, and `0.0.0` identified nothing.
- 49cb6b1: Dependency updates: OpenTelemetry 2.11 / 0.222 in the SDK, zod 4.6 in the contracts, and newer `yaml` and `fast-xml-parser` in the CLI.
- 2682df5: TypeScript projects that load these packages with `require` now get CommonJS type declarations. Every package pointed both `import` and `require` at the ESM declaration file, so under `moduleResolution: node16` a CommonJS consumer got types describing an ES module ("masquerading as ESM"). The files that run are unchanged.
- Updated dependencies [63cd348]
- Updated dependencies [49cb6b1]
- Updated dependencies [2d07cc2]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [b23f674]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/sdk@0.2.3

## 0.2.1

### Patch Changes

- a04f9f7: Stop a broken `flakemetry.yml` from failing a build, and make the tracker's environment settings work.

  `flakemetry run` resolved the config before spawning the wrapped command, so an invalid config file raised and the test suite never ran — the wrapper exists precisely so that Flakemetry cannot fail a build. It now warns and carries on. Config errors also arrive as a diagnosis rather than a Node stack trace.

  `FLAKEMETRY_TRACKER_ENABLED`, `FLAKEMETRY_TRACKER_AFTER_DAYS` and `FLAKEMETRY_TRACKER_RECOVERY_DAYS` were documented, passed through both compose files, and read by nothing. They now reach the policy layer like every other setting.

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/sdk@0.2.2

## 0.2.0

### Minor Changes

- fc7f57f: Add `run`, `flaky` and `doctor`. `flakemetry run -- pnpm test` wraps a test command, uploads the results afterwards and exits with the command's own code — an upload problem warns but never turns a green build red. `flakemetry flaky` lists the flaky board from the terminal (`--json` for scripting, `--quarantined` to filter), and `flakemetry doctor` reports the configuration, connectivity and what the token is allowed to do, with the token redacted. Both query commands need a token with the `read` scope.
- 6c2680d: Add the `quarantine` token scope and `flakemetry quarantine`.

  `TOKEN_SCOPES` gains a third entry alongside `ingest` and `read`. It is separate because it is the one call that can stop a failing test from blocking a build, and that should be granted deliberately rather than arriving with the ability to read. Anything narrowing a `TokenScope` union will see the new member.

  `flakemetry quarantine <testId>` holds a test in or out of quarantine by hand, and `--auto` hands it back to the scorer. A decision made this way is not overwritten on the next run.

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/sdk@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [3187041]
  - @flakemetry/sdk@0.2.0

## 0.1.0

### Minor Changes

- b2a2d3d: First public release of the Flakemetry packages: the OpenTelemetry SDK and Playwright reporter for shipping tests as traces, the shared zod contracts and identity/scoring core, and the `flakemetry` CLI.

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
  - @flakemetry/sdk@0.1.0
