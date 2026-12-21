# @flakemetry/vitest-reporter

Vitest reporter for [Flakemetry](https://github.com/AKogut/flakemetry). It records every test of a run, so a test that passes only on a retry reads as flaky, and sends the run to Flakemetry over OpenTelemetry when Vitest finishes.

It supports Vitest 1.6 to 5 (`vitest` `^1.6.0 || ^2.0.0 || ^3.0.0 || ^4.0.0 || ^5.0.0`), on Node 22.15 or later.

## Install

```bash
npm i -D @flakemetry/vitest-reporter
```

`vitest` is a peer dependency, so the reporter runs in the Vitest your project already has.

## Usage

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    reporters: ['default', '@flakemetry/vitest-reporter'],
  },
})
```

Set the endpoint and token in CI:

```bash
FLAKEMETRY_ENDPOINT=https://ingest.example.com
FLAKEMETRY_TOKEN=fmk_...
```

The reporter derives commit, branch, PR number and CI run id from the environment (GitHub Actions, GitLab CI, CircleCI and Jenkins) and sends the run when Vitest finishes. In watch mode, each rerun is sent as a run of its own. With an endpoint and a token, each run also syncs the repository's CODEOWNERS and the notification channels in `flakemetry.yml`, looked up from Vitest's `root` upwards.

Upload is fail-open: if the endpoint is unreachable, your test run still succeeds.

Vitest 4 dropped `onFinished` and reports through `onTestRunEnd`. The reporter implements both hooks, and sends each run once when Vitest calls both.

## What it records

- **Every try.** A test that passes after a retry, from `retry` in the config or on the test, is recorded as flaky, and each failed try before it is an execution of its own with its error, so the test page says why it failed. A test that fails on every try is one failure per try. Vitest 5 gives each try its own start and duration. Vitest 1 to 4 give one duration for all of them, so the reporter shares it out equally, and when a try left several errors (`expect.soft`, or a hook that failed too), only the errors of the first and the last failed try are certain, and those between have none. Vitest drops the errors of a test that is skipped in the end.
- **Repeats.** A test with `repeats` is one pass when every round passed, and one failure for each round that failed.
- **Statuses.** Vitest's `pass` is a pass, or flaky after a retry. `fail` is a failure. `skip` and `todo` are skipped, and so is a test with no result. A test marked `test.fails` that failed as expected is a pass, however often Vitest tried it.
- **The failure.** The first error of a failed try, with its name, message and stack.
- **Identity.** The file path relative to Vitest's `root`, the names of the enclosing `describe` blocks as the suite, such as `checkout > totals`, and the test's name as the title.
- **Timing.** Each test's start and duration as Vitest measured them. The run starts when Vitest starts it.
- **The verdict.** The run is passed or failed as Vitest's exit code says. A test file that does not load, or holds no tests, is recorded as a failed execution called `(failed to load)`. A hook that throws, and an unhandled error unless `dangerouslyIgnoreUnhandledErrors` is set, is one called `(error outside the tests)`. A global teardown and the coverage thresholds fail after the reporter has finished, so it cannot see them.
- **A variant per project.** When Vitest runs more than one project, each test gets its project's name as the variant, so a test that fails only in `jsdom` is not scored against its `node` runs. A config with one project gets no variant, so its identities stay as they are. `FLAKEMETRY_VARIANT` goes in front, `nightly/jsdom`, as it does for every reporter.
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

```ts
reporters: ['default', ['@flakemetry/vitest-reporter', { outputFile: 'flakemetry-results.json' }]]
```

When the CI variables do not name the commit and branch, `FLAKEMETRY_COMMIT_SHA` and `FLAKEMETRY_BRANCH` do, or the run lands on commit `0000000` and branch `local`. `FLAKEMETRY_SHARD_INDEX` and `FLAKEMETRY_SHARD_TOTAL` (1-based) place a run in a suite split some other way than `--shard`. The [configuration reference](https://akogut.github.io/flakemetry/reference/configuration#reporter-transport-playwright-vitest-jest-webdriverio) lists these and the other variables every reporter reads, and the [reporters guide](https://akogut.github.io/flakemetry/guide/reporters#vitest) covers variants and sharded suites across reporters.

## License

MIT © Andrii Kohut
