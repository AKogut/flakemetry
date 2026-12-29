# @flakemetry/jest-reporter

Jest reporter for [Flakemetry](https://github.com/AKogut/flakemetry). It records every test of a run, so a test that passes only on a retry reads as flaky, and sends the run to Flakemetry over OpenTelemetry when Jest finishes.

It takes Jest 28 or later as a peer (`jest` `>=28`) and runs on Node 22.15 or later.

## Install

```bash
npm i -D @flakemetry/jest-reporter
```

`jest` is a peer dependency, so the reporter runs in the Jest your project already has.

## Usage

```js
// jest.config.mjs
export default {
  reporters: ['default', '@flakemetry/jest-reporter'],
}
```

Set the endpoint and token in CI:

```bash
FLAKEMETRY_ENDPOINT=https://ingest.example.com
FLAKEMETRY_TOKEN=fmk_...
```

The reporter derives commit, branch, PR number and CI run id from the environment (GitHub Actions, GitLab CI, CircleCI and Jenkins) and sends the run when Jest calls `onRunComplete`. With an endpoint and a token, each run also syncs the repository's CODEOWNERS and the notification channels in `flakemetry.yml`, looked up from Jest's `rootDir` upwards.

Upload is fail-open: if the endpoint is unreachable, your test run still succeeds.

## What it records

- **Every try Jest keeps.** A test that passes after `jest.retryTimes()` retried it is recorded as flaky. No option of `retryTimes` is needed for that: Jest counts how many times it ran each test. To see why the first try failed, set `logErrorsBeforeRetry: true`:

  ```js
  jest.retryTimes(2, { logErrorsBeforeRetry: true })
  ```

  Jest then keeps the errors of the failed tries, and each one is an execution of its own before the flaky one. Without it, Jest drops them, so the flaky test is one execution with no error, and a test that fails on every try is one failure with the error of its last try. When a try left several errors, such as one from the test and one from `afterEach`, only the errors of the first and the last failed try are certain, and those between have none.
- **`entireDescribe`.** With `jest.retryTimes(n, { entireDescribe: true })`, Jest runs every test of the block again when one fails, and its results do not say which one failed, so every test of the block that passes in the end is recorded as flaky. Add `logErrorsBeforeRetry: true` and only the tests that failed are.
- **Statuses.** Jest's `passed` and `focused` are a pass, or flaky after a retry. `failed` is a failure. Every other status, such as `skipped`, `pending`, `todo` and `disabled`, is skipped.
- **The whole failure.** Jest renders a failure as one string whose first line, such as `expect(received).toBe(expected)`, is the same for every `toBe` in a project. The reporter keeps everything before the first stack frame as the message, without colour codes, on one line and up to 1,000 characters, so the expected and received values are there to read, and failures that compare different status codes do not share one error signature. The whole text, without colour codes, is the stack. Only a test's first failure message is kept.
- **Identity.** The file path relative to Jest's `rootDir`, the titles of the enclosing `describe` blocks as the suite, such as `checkout > totals`, and the test's title.
- **Timing.** Each test's start and duration as Jest measured them, which for a retried test are those of its last try. The failed tries before it get the same start and no duration. Jest gives the start since version 30. Before that, every test is recorded as starting when the run started.
- **The verdict.** The run is passed or failed as Jest's exit code says, which an obsolete snapshot can decide too. A test file that does not load, or holds no tests, is recorded as a failed execution called `(failed to load)`. An `afterAll` that throws, or an error thrown after the tests ended, is one called `(error outside the tests)`. A `globalSetup` that throws ends the run before the reporter starts, so nothing is sent. `globalTeardown` and the coverage thresholds fail after it has finished, so it cannot see them.
- **A variant per project.** When Jest runs more than one project, each test gets its project's `displayName` as the variant, so a test that fails only in `jsdom` is not scored against its `node` runs. A project without a `displayName` gets no variant, and neither does a config with one project, so its identities stay as they are. `FLAKEMETRY_VARIANT` goes in front, `nightly/jsdom`, as it does for every reporter.
- **Shards.** A run started with `--shard=2/4` records its shard, and in CI its idempotency key names it, so the shards of one CI run arrive as runs of their own and none replaces another.

## Configuration

| Variable | Option | Default | Effect |
|---|---|---|---|
| `FLAKEMETRY_ENDPOINT` | `endpoint` | none | Ingestion endpoint (required to upload) |
| `FLAKEMETRY_TOKEN` | `token` | none | Project ingest token (required to upload) |
| `FLAKEMETRY_TRANSPORT` | `transport` | `otlp` | `otlp` or `json`. An OTLP export that fails is sent again as JSON |
| `FLAKEMETRY_COMPRESSION` | none | off | `gzip` to compress the OTLP export |
| `FLAKEMETRY_BUFFER_DIR` | `bufferDir` | off | Buffer runs here when delivery fails; replayed on the next run |
| `FLAKEMETRY_REQUEST_TIMEOUT_MS` | `timeoutMs` | `30000` | How long one request may go without an answer |
| `FLAKEMETRY_DELIVERY_BUDGET_MS` | `budgetMs` | `300000` | How long everything sent after the tests may take together. What does not fit is skipped, with one line on stderr |
| `FLAKEMETRY_SAMPLE_RATE` | `sampleRate` | `1` | Fraction (0–1) of *passing* runs to upload; runs with a failure or flake always upload |
| `FLAKEMETRY_OUTPUT_FILE` | `outputFile` | none | Also write the batch to this file, whether or not it is uploaded |
| `FLAKEMETRY_VARIANT` | none | none | A variant for the whole run, in front of the project's |

An option in the config wins over its variable. Options go in the reporter entry:

```js
reporters: ['default', ['@flakemetry/jest-reporter', { outputFile: 'flakemetry-results.json' }]]
```

When the CI variables do not name the commit and branch, `FLAKEMETRY_COMMIT_SHA` and `FLAKEMETRY_BRANCH` do, or the run lands on commit `0000000` and branch `local`. `FLAKEMETRY_SHARD_INDEX` and `FLAKEMETRY_SHARD_TOTAL` (1-based) place a run in a suite split some other way than `--shard`. The [configuration reference](https://akogut.github.io/flakemetry/reference/configuration#reporter-transport-playwright-vitest-jest-webdriverio) lists these and the other variables every reporter reads, and the [reporters guide](https://akogut.github.io/flakemetry/guide/reporters#jest) covers variants and sharded suites across reporters.

## License

MIT © Andrii Kohut
