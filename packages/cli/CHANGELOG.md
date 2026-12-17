# @flakemetry/cli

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
