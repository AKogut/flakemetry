# @flakemetry/playwright-reporter

Playwright reporter for [Flakemetry](https://github.com/AKogut/flakemetry). Emits every test execution as an OpenTelemetry span so your test history becomes telemetry rather than a static report.

## Install

```bash
pnpm add -D @flakemetry/playwright-reporter
```

## Usage

```ts
import { defineConfig } from '@playwright/test'

export default defineConfig({
  reporter: [['@flakemetry/playwright-reporter']],
})
```

Playwright still prints the results in the terminal. With version 1.2.6 of the reporter or an older one it does not, so name a reporter for the terminal as well: `reporter: [['list'], ['@flakemetry/playwright-reporter']]`.

Set the endpoint and token in CI:

```bash
FLAKEMETRY_ENDPOINT=https://ingest.example.com
FLAKEMETRY_TOKEN=fmk_...
```

That is the whole setup. The reporter derives commit, branch, PR number and CI run id from the environment (GitHub Actions, GitLab CI, CircleCI and Jenkins) and exports the run over OTLP when the suite finishes.

## What it captures

- Every attempt as its own execution, with retries linked to their first attempt
- A test marked `test.fail()` as Playwright counts it: a failure it expected is a pass, and a pass it did not expect is a failure
- The status Playwright gave the run, so a run that went green on a retry is passed. A test that `maxFailures` or Ctrl+C cut short is skipped
- Errors outside the tests, such as a file that does not load or a global setup or teardown that throws, each as a failed execution called `(error outside the tests)`
- Failure messages and stack traces as span exception events
- The steps of a test, without what it typed: `Fill "[hidden]" getByLabel('Password')`. The same goes for the call log in an error
- Artifact references (screenshot / video / trace) as workspace-relative paths
- A stable identity per test that survives file moves and renames
- Each project as its own variant when the config has more than one, so a test that fails only in WebKit is not scored against its Chromium runs

## Configuration

| Variable | Effect |
|---|---|
| `FLAKEMETRY_ENDPOINT` | Ingestion endpoint (required to upload) |
| `FLAKEMETRY_TOKEN` | Project ingest token (required to upload) |
| `FLAKEMETRY_TRANSPORT` | `otlp` (default) or `json` |
| `FLAKEMETRY_COMPRESSION` | `gzip` to compress the OTLP export |
| `FLAKEMETRY_BUFFER_DIR` | Buffer runs here when delivery fails; replayed on the next run |
| `FLAKEMETRY_REQUEST_TIMEOUT_MS` | How long one request may go without an answer (default `30000`) |
| `FLAKEMETRY_DELIVERY_BUDGET_MS` | How long everything sent after the tests may take together (default `300000`). What does not fit is skipped, with one line on stderr |
| `FLAKEMETRY_SAMPLE_RATE` | Fraction (0–1) of *passing* runs to upload; runs with a failure or flake always upload |
| `FLAKEMETRY_OUTPUT_FILE` | Also write the batch to a file (useful for debugging) |
| `FLAKEMETRY_VARIANT` | A variant for the whole run, in front of the project's |

All but the compression and the variant can be passed as reporter options instead:

```ts
reporter: [['@flakemetry/playwright-reporter', { sampleRate: 0.25 }]]
```

Upload is fail-open: if the endpoint is unreachable, your test run still succeeds.

## License

MIT © Andrii Kohut
