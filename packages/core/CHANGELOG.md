# @flakemetry/core

## 1.6.0

### Minor Changes

- d7b23f0: `resolveIdentities` finds renamed tests through the words of their titles, with the same results and much
  faster: 5,000 renamed tests in a file of 5,000 long titles take a second instead of a minute. The search
  stops at `RENAME_WORK_LIMIT`, or at the new option `renameWorkLimit`. The titles that are left count as
  new tests, and the new option `onRenamesSkipped` gets their number.

### Patch Changes

- d108850: The type of an error is cleaned of credentials like its message, and `isSecretName` tells whether a
  field named so holds one. Parameters that a server cleaned carry the hash of what they were, so
  `hashParams` gives the test the same identity as before, and the label of the test ends with the start
  of that hash, so two variants that differ only in a hidden value can still be told apart.
- d108850: More credentials are taken out of an error before it is stored or shown: tokens of npm, Stripe, Google,
  SendGrid, Hugging Face, DigitalOcean, Shopify, PyPI, Docker, Atlassian and Linear, the secret part of
  Slack, Discord, Teams and Telegram URLs, signatures of signed URLs, a token used as the user of a URL,
  the values of cookies, passwords given to `curl` or as an option such as `--password value`, XML
  elements named after a secret, and tokens that colour codes split. An error that holds one of these can
  get another signature than before. Text without any sign of a credential is passed over much faster.
- Updated dependencies [d108850]
  - @flakemetry/contracts@1.6.2

## 1.5.1

### Patch Changes

- 76c2eb1: CODEOWNERS now gives the same owners as on GitHub. A folder without a `/` at the end, such as `/tests/checkout`, covers its files, a line without owners takes away the owners set above it, a note after `#` is no longer read as an owner, and `\ ` stands for a space in a path. Files with GitLab sections work too: each section gives its own owners, and a line without owners takes the defaults of its section. A rule from `parseCodeowners` now has `path` in place of `regex`; read owners with `matchCodeowners`.
- fe71b95: Test titles and error messages in any alphabet are now read word by word. Before, only the letters a to z and digits counted, so two different tests with Ukrainian, Greek or Chinese titles could look like one renamed test, and unrelated errors in these languages fell into one group. Matching many new titles with a long list of old ones is also much faster.
- Updated dependencies [cc29e29]
- Updated dependencies [ec6cdc7]
  - @flakemetry/contracts@1.6.1

## 1.5.0

### Minor Changes

- 575117f: `settleTests` joins the attempts of each test of a run and says whether it passed, failed, was flaky or was skipped. `checkoutRoots` and `withoutCheckout`, which take the folder of the checkout out of a stack, are exported too.

## 1.4.0

### Minor Changes

- 1bd8b5b: The comments on a pull request, from the summary and from the quality gate, say why a test failed. A flaky test has the error of its first failed try under its name. A failed test has its last error, and `first try: …` when that one was different.
  
  `GET /v1/runs/summary` and `GET /v1/runs/gate` have the first error in the new field `firstErrorMessage`. `@flakemetry/core` exports what the CLI and the server share for this: `errorHeadline`, `plainErrorText` and `isSameError`.

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0

## 1.3.2

### Patch Changes

- e4a724e: A failure whose message holds an id in hexadecimal is one error group. The identity of a Java object (`com.app.User@1a2b3c4`), an id of MongoDB, the SHA of a commit, a trace id and a UUID without dashes made a new group on each run, and each new group was one more root-cause analysis to pay for. They count as one placeholder now, as numbers do. A stored group moves to its new signature when the failure comes again, with its count, its cluster and its analysis.
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/contracts@1.5.0

## 1.3.1

### Patch Changes

- 3032555: A run with a very long branch or CI run id is stored. Before, the API answered `202`, the database could not index the text, and the run was lost after five attempts. Now a branch or a CI run id of more than 1,000 bytes is stored cut, with `…` and eight characters that tell it from others with the same start, as the name of a test is. The shards of the run stay together, and the filter by branch, the summary of a commit and the gate find it by the whole text.
  
  An error with one word of several thousand letters, or with several megabytes of hexadecimal digits, is grouped with similar errors like any other. Before, its run had no error groups, analysis and alerts.
- Updated dependencies [9d105cf]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [59c4c3c]
- Updated dependencies [f142d8a]
  - @flakemetry/contracts@1.4.0

## 1.3.0

### Minor Changes

- 6a3c9b2: The same failure has the same signature in every checkout folder, on Linux, macOS and Windows. Before, the folder was a part of it, so a project that runs on two CI providers, or on a runner that changed its folder, paid for the analysis of one failure twice.
  
  A stored signature moves to the new form when its failure comes back, and keeps its count, its cluster and its analysis. Where one failure already has two stored signatures, the first one that comes back goes on, and the other one stays with its history. Workers of an older version store the old form, so update all of them together.

### Patch Changes

- 967d549: More kinds of credentials are taken out of an error before it is stored, sent to a model or posted to Discord. Before, these stayed as they were: `AWS_SECRET_ACCESS_KEY=…`, OpenAI project keys, Slack tokens, fine-grained GitHub tokens, GitLab tokens, a password in a URL without a user, and `Authorization: Basic …`. Now they go, and so does the value of any name that ends in `SECRET`, `KEY`, `TOKEN` or `PASSWORD` and is followed by `=` or `:`. A quoted value goes as a whole, where before only its first word did.
  
  Less of the ordinary text is cut. `token: undefined` and `password: must be at least 8 characters` stay as they are now, and names such as `primaryKey` and `cacheKey` do not count.
  
  An error whose cleaned text changes gets a new signature once. Its next failure then starts a new group and may be analysed again. Errors that are already stored are not cleaned again.
  
  A very long word in an error no longer holds up the worker. Before, the time grew with the square of its length.
- 6cbe4c3: Tests whose parameters differ only inside a nested object are told apart. Before, the keys inside nested objects were ignored, so `{ user: { role: 'admin' } }` and `{ user: { role: 'guest' } }` shared one history, and when one of them failed, both looked flaky.
  
  Nothing changes for flat parameters, variants and lists of plain values: their tests keep their history, quarantine and score.
  
  Tests with nested parameters are put right by their next run. The case that was reported first keeps the shared history and the quarantine. Every other case starts a new history without a quarantine, so if it fails, it can break a build again. The runs that are already stored stay together, because nothing recorded which case each of them was. A test with nested parameters that had also moved or been renamed keeps its history when its next run is of a new commit. When that run repeats a commit that was already reported, the test starts a new history.
  
  Update the SDK together with the server. An older SDK still takes two such cases for attempts of one test when it sends a run over OTLP.
- 07205ae: A private key in an error is taken out before the error is stored, sent to a model or posted to a chat: PKCS #8, RSA, EC, OpenSSH and PGP keys, in plain text and in JSON, also when the text was cut off before the key ends. Public keys and certificates stay.
- 38098f9: A basic login is taken out of an error also when the word `basic` stands before it twice, as in `password: basic Basic dXNlcjpwYXNz`. An error that is read back from the database and scrubbed again stays as it is, so it keeps its signature.
- b720e38: Runs whose commit is not known are no longer compared with one another as one commit. They are stored with the commit `0000000`, and the score took them all for the same code. A test that was green before a change and red after it looked like a flake: the same twelve runs scored 0.63 without commits and 0.23 with them. Now only the retries inside one such run count as results on one commit.
  
  Two more places made the same mistake. Bisect could say that a test failed on the same commit as its last green run, or name `0000000` as the commit that broke it. Now it leaves these runs out. And a failure that many tests shared was set aside because the test had passed in another run without a commit. Now such a failure counts.
  
  A test gets its new score the next time it runs. `@flakemetry/contracts` has the placeholder as `UNKNOWN_COMMIT`, with `isKnownCommit` to check for it.
- bd1be36: A run with a very long test title, suite or file path is stored.
  
  The server accepted such a run and then could not store it, because a database index takes at most about 2,700 bytes. All tests of the run were missing from the dashboard. A name over 1,000 bytes is now stored cut, with `…` and eight characters that tell it from others with the same start. A test is still recognized by its whole name.
- Updated dependencies [2ce9b07]
- Updated dependencies [a092c95]
- Updated dependencies [6136295]
- Updated dependencies [98a45e3]
- Updated dependencies [3dc2d2b]
- Updated dependencies [b720e38]
- Updated dependencies [ae0bff2]
- Updated dependencies [b720e38]
  - @flakemetry/contracts@1.3.0

## 1.2.0

### Minor Changes

- 403ede2: `resolveIdentities` resolves all the tests of a run at once. A known test that is in the run, or that you name in `seenIdentityIds`, is never taken for one that moved, so tests with the same suite and title in different files keep their own identities. When several known tests could be the one that moved, they are paired by file name, and a pair that is not the only one is not made. `resolveIdentity` follows the same rules for a single test: when more than one known test could have moved, it now answers `new` instead of the first one.
  
  `findMoveCandidates` gives the known tests whose move is in question, and `findAliasesOfOtherTests` the aliases of a test that turn out to be tests of their own.

### Patch Changes

- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
  - @flakemetry/contracts@1.2.0

## 1.1.1

### Patch Changes

- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/contracts@1.1.0

## 1.1.0

### Minor Changes

- 5f3d3f8: `computeErrorSignature` no longer gives one hash to assertions that compare different status codes, such as `expected 403 to be 200` and `expected 500 to be 200`, and it leaves frames from `node_modules` out when the stack has others. The hash of such an error changes, so its next failure is a new signature and is analysed once more. If library frames were most of the old stack, it can also start a cluster of its own, where a known issue has to be marked again. Every other hash, and every `template`, stays the same.
- 6840e11: `scrubSecrets` takes credentials out of a text and leaves the rest. `scrubText` and `scrubError` take out personal data too: emails, IP addresses and user names in home paths.

## 1.0.0

### Major Changes

- d3f1991: 1.0, with nothing to change on your side: this version makes no breaking change compared with the release before it. Options, environment variables, commands, exports, the Node version (22.15 or later) and the accepted test runner versions are the same.
  
  What changes is the promise. From here a breaking change to a package comes only in a new major version, and so does raising the minimum Node version or no longer accepting a test runner version. A range such as `^1.0.0` therefore takes new features and fixes and nothing that breaks. [Versions and compatibility](https://akogut.github.io/flakemetry/reference/versioning) says what counts as breaking for the packages, `flakemetry.yml`, the REST API, the OTLP conventions and the database.
  
  If your `package.json` has a 0.x range such as `^0.5.1`, change it to `^1.0.0`: a 0.x range never reaches 1.0.

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0

## 0.4.2

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0

## 0.4.1

### Patch Changes

- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0

## 0.4.0

### Minor Changes

- 9b5fce1: A run has a page of its own in the dashboard, and `GET /v1/runs/{id}` returns what that page needs. A run carries `ciRunId`, `shardIndex` and `shardTotal`, and `ciRunUrl`, a link to its GitHub Actions run when the project has a GitHub repository. Each execution carries `startedAt`, `hasSpans`, and `setAside`, which is `mass` or `shared` when scoring leaves the failure out of its test's score. A run's `counts` are now the counts the run stored when it was ingested, the same numbers `GET /v1/runs` lists, so the two agree after retention has removed some of its executions. `@flakemetry/core` exports `SET_ASIDE_REASON`, the code and wording of each reason a failure is set aside.

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0

## 0.3.1

### Patch Changes

- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0

## 0.3.0

### Minor Changes

- ecf9da1: A run where most of the suite failed no longer counts as evidence that each test is flaky. Failures from a run with at least 5 failing tests that are at least half of what it executed are left out of the score, and the test carries a `MASS_FAILURES_SET_ASIDE` reason saying how many.
- e537939: Node 22.15 or later is now required, and each package declares it in `engines`. `@flakemetry/sdk` moves to OpenTelemetry 3, which needs that Node and `@opentelemetry/api` 1.10; the reporters are tested on Node 22.15 exactly.
- 5644555: A partial outage no longer counts as evidence that each test is flaky. A failure is left out of the score when at least 5 tests, and at least a tenth of the run, failed with the same error, the test did not pass on a retry in that run, and the same test passed on that commit in another run. The test carries a `SHARED_FAILURES_SET_ASIDE` reason saying how many. A bug that fails on every run of its commit keeps counting. The model version moves to `0.5.0`, and existing scores change the next time a test runs.
- a8c2e78: Add `extractTestCaseId`, which reads a test-case id from a test title, so the same case can be recognised across runners that name it differently. By default it accepts `TC`, letters and digits separated by `-` or `_`, and returns the id as `TC-AUTH-001`. Pass a pattern for another shape.

### Patch Changes

- 52c2efa: Test health no longer calls a project free of flakes because nothing reached the quarantine bar. `health.metrics` adds `passedOnRetry`, the tests that failed and then passed on a retry, per week and in total, and `highestScore`. Scores, health events and trend rows are now dated from a test's newest execution rather than the time of processing, so replaying or importing old results gives real history. The model version moves to `0.4.0`, and existing scores change the next time a test runs.
- 6d1a75e: Reason codes now describe what happened. `PASS_ON_RERUN` needs a retry inside one run, a test that has only ever been skipped scores 0 with `NEVER_EXECUTED`, and `RECENT_INSTABILITY` needs at least one failure. A row with status `flaky`, which is how Vitest, Jest and pytest report a passing retry, now counts as evidence instead of being ignored.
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

## 0.2.0

### Minor Changes

- 4667bbd: Node 22.12 or later is now required, and each package declares it in `engines`. Node 20 reached end-of-life in April 2026; the reporters are tested on Node 22.12 exactly.

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0

## 0.1.3

### Patch Changes

- 2d07cc2: File paths are normalized by segment, so equivalent spellings of a path give one fingerprint. `/./tests/a.spec.ts`, `././tests/a.spec.ts`, `tests//a.spec.ts` and `tests/./a.spec.ts` used to give different fingerprints, which could split one test's history across identities when it was reported through more than one route. Paths without such segments normalize exactly as before, so existing fingerprints do not change.
- 2682df5: TypeScript projects that load these packages with `require` now get CommonJS type declarations. Every package pointed both `import` and `require` at the ESM declaration file, so under `moduleResolution: node16` a CommonJS consumer got types describing an ES module ("masquerading as ESM"). The files that run are unchanged.
- Updated dependencies [63cd348]
- Updated dependencies [49cb6b1]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0

## 0.1.2

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0

## 0.1.0

### Minor Changes

- b2a2d3d: First public release of the Flakemetry packages: the OpenTelemetry SDK and Playwright reporter for shipping tests as traces, the shared zod contracts and identity/scoring core, and the `flakemetry` CLI.

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
