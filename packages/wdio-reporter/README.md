# @flakemetry/wdio-reporter

WebdriverIO reporter for [Flakemetry](https://github.com/AKogut/flakemetry). It records every attempt of every test, so a test rescued by a retry reads as flaky, gives each capability its own history, and turns WebdriverIO commands into a trace.

It supports WebdriverIO 9 and 10 (`@wdio/cli` `^9.0.0 || ^10.0.0`) with the Mocha and Jasmine frameworks, on Node 22.15 or later.

## Install

```bash
npm i -D @flakemetry/wdio-reporter
```

## Usage

```ts
// wdio.conf.ts
export const config: WebdriverIO.Config = {
  reporters: ['spec', '@flakemetry/wdio-reporter'],
}
```

Set the endpoint and token in CI:

```bash
FLAKEMETRY_ENDPOINT=https://ingest.example.com
FLAKEMETRY_TOKEN=fmk_...
```

The reporter derives commit, branch, PR number and CI run id from the environment and sends each worker's results when the worker finishes. A delivery problem never fails the run.

## What it records

- **Every attempt.** Mocha retries, from `this.retries()` or `mochaOpts.retries`, arrive as separate attempts. A test that fails and then passes is recorded as flaky, with the pass linked to its first attempt.
- **The whole failure.** The error message is kept up to the stack, so a failed `toHaveText` shows the text it expected and the text it received.
- **Hooks.** A `before` or `after` hook that fails is recorded as a failed execution named after the hook. A test that never ran because of it is skipped, not failed, so its pass on the next run is not called flaky. WebdriverIO 9 sends no event for the tests a failed `before all` hook stopped, so those are missing from the run rather than skipped.
- **The verdict.** Each worker's batch is passed or failed as WebdriverIO counted it, so a test rescued by a retry leaves it passed. When WebdriverIO counts a failure that no test or hook explains, such as a spec file that does not load, the batch holds a failed execution called `(error outside the tests)` for that spec file.
- **Commands as spans.** Every WebdriverIO command between the start and the end of a test becomes a span with its name, timing and status, so the test has a trace in the dashboard. An `expect-webdriverio` assertion is a step, with the commands it polled under it, and a passing `beforeEach` hook is a step with its own commands. An execution keeps up to 500 spans.
- **A variant per capability.** When the config runs more than one capability, each test gets its capability as the variant, so a test that fails only on Android reads as an Android failure. The variant is the capability's `flakemetry:variant` if it has one, otherwise its `platformName` with its `browserName` or `appium:deviceName`: `Android Pixel 8`, `iOS iPhone 15`, `chrome`. Two capabilities that read the same get their position, `chrome (2)`. A config with one capability gets no variant, so identities recorded through JUnit or Allure stay as they are. `FLAKEMETRY_VARIANT` goes in front, `nightly/Android Pixel 8`, as it does for every reporter.

```ts
capabilities: [
  { platformName: 'Android', 'appium:deviceName': 'Pixel 8', 'flakemetry:variant': 'android-14' },
  { platformName: 'iOS', 'appium:deviceName': 'iPhone 15', 'flakemetry:variant': 'ios-17' },
]
```

`flakemetry:variant` is a W3C extension capability, sent to the driver with the rest. Chromedriver accepts it. A grid or server that refuses capabilities it does not know can take `FLAKEMETRY_VARIANT` from each job instead.

## One batch per worker

WebdriverIO runs each spec file of each capability in a worker of its own, with its own reporter. Each worker sends its own batch under its own idempotency key, so a run of 40 spec files on two devices arrives as 80 batches of one CI run, and none replaces another.

WebdriverIO waits for a worker's upload before the worker exits, for up to `reporterSyncTimeout`, 5 seconds by default. Raise it if your uploads take longer:

```ts
export const config: WebdriverIO.Config = {
  reporterSyncTimeout: 30_000,
}
```

When `FLAKEMETRY_OUTPUT_FILE` or the `outputFile` option is set, each worker writes its batch to its own file, with the worker id in the name: `flakemetry-results.json` becomes `flakemetry-results-0-0.json`, `flakemetry-results-1-0.json` and so on. A spec file that `specFileRetries` runs again keeps its worker id, so its next batch goes to `flakemetry-results-0-0-retry1.json`. A file that exists is never overwritten, so start each run with an empty directory. The file is written before the upload starts. To upload the files in a later step, send each one with the CLI. The GitHub Action uploads one file per step, so use the loop:

```bash
for file in flakemetry-results-*.json; do
  npx @flakemetry/cli upload "$file"
done
```

## What it cannot see

- Jasmine has no retries of its own. WebdriverIO's repeat argument, `it('...', fn, timeout, 2)`, runs the function again inside one test and tells no reporter about the failed tries, so such a test arrives as one pass. The same holds for that argument under Mocha.
- WebdriverIO writes the error of a spec file that does not load to the output of the worker and does not give it to reporters, so the execution recorded for it says where to look and not what went wrong.
- `specFileRetries` runs the spec file again in a new worker, and each attempt is a batch of its own.
- A multiremote run drives every browser from one worker, so it gets no capability variant.
- The reporter learns how many capabilities the config runs by reading the config file the runner loaded: the path given to `wdio run`, or `wdio.conf.ts` or `wdio.conf.js` in the working directory. If WebdriverIO is started some other way, give each capability a `flakemetry:variant`.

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
| `FLAKEMETRY_OUTPUT_FILE` | Also write each worker's batch to a file, with the worker id in its name |
| `FLAKEMETRY_VARIANT` | A variant for the whole run, in front of the capability's |

All but the compression and the variant can be passed as reporter options instead:

```ts
reporters: [['@flakemetry/wdio-reporter', { outputFile: 'flakemetry-results.json' }]]
```

## License

MIT © Andrii Kohut
