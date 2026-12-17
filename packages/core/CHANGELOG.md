# @flakemetry/core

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
