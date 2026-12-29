# Reporters

Flakemetry ships native reporters for **Playwright**, **Vitest**, **Jest**, **WebdriverIO**, and **pytest**. They share
one OpenTelemetry model, so runs from any of them land with the same test identity and
flaky scoring. No native reporter for your runner?
[Upload JUnit XML instead](/guide/junit). To read one run in a browser with no server, write an
[HTML report](/guide/html-report).

Every reporter reads two environment variables:

- `FLAKEMETRY_ENDPOINT` — your ingestion API base URL.
- `FLAKEMETRY_TOKEN` — the per-project bearer token from the dashboard.

A reporter never changes the exit code of your test run. What it could not write or send costs one
line on stderr that says what and why, and the rest still goes:

```text
flakemetry: the results file was not written (EACCES: permission denied, open 'out/results.json')
```

When the server refuses the run, the line has the status, the error and the first field that is wrong:

```text
flakemetry: upload skipped (status 400: invalid_payload: resource.branch: Too small: expected string to have >=1 characters)
```

Only the status is there when the answer did not come from Flakemetry, such as the page of a proxy.
Your token is never in the line. If the server repeats it, you see `***`.

A value the server would refuse costs only that value where it can. An error with no message is
stored as `test failed`, a duration over 24.8 days as 0 ms, and a `FLAKEMETRY_COMMIT_SHA` that is not
a SHA counts as missing. A run that starts before the year 2000 or more than a day ahead of now, as on
a device whose clock was not set, gets its time from its end or from the moment of the upload.

You can also point a reporter at a file with `FLAKEMETRY_OUTPUT_FILE` and upload later —
handy for splitting the test step from the upload step in CI (see the
[GitHub Action](/guide/github-action)). The file holds the results and the paths of the
screenshots, videos and traces, and the upload sends those too.

## Playwright

```ts
import { defineConfig } from '@playwright/test'

export default defineConfig({
  reporter: [['@flakemetry/playwright-reporter']],
})
```

Playwright still prints the results in the terminal. With version 1.2.6 of the reporter or an older
one it does not, so name a reporter for the terminal as well:
`reporter: [['list'], ['@flakemetry/playwright-reporter']]`.

A test marked `test.fail()` is recorded as Playwright counts it: a failure it expected is a pass,
and a pass it did not expect is a failure, with Playwright's message `Expected to fail, but passed.`
So a known defect covered by such a test does not read as flaky. A test that `maxFailures` or Ctrl+C
cut short is skipped, as Playwright counts it.

## Vitest

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    reporters: ['default', '@flakemetry/vitest-reporter'],
  },
})
```

Each failed try of a retried test is its own execution, with its error, so a flaky test says why it
failed the first time.

## Jest

```js
// jest.config.mjs
export default {
  reporters: ['default', '@flakemetry/jest-reporter'],
}
```

Jest drops the error of a try it repeats. Tell it to keep them, and a flaky test says why it failed
the first time:

```js
jest.retryTimes(2, { logErrorsBeforeRetry: true })
```

## WebdriverIO

```bash
npm i -D @flakemetry/wdio-reporter
```

```ts
// wdio.conf.ts
export const config: WebdriverIO.Config = {
  reporters: ['spec', '@flakemetry/wdio-reporter'],
}
```

It supports WebdriverIO 9 and 10 with Mocha and Jasmine. Every attempt is its own execution, so
a test that passes on a Mocha retry (`this.retries()` or `mochaOpts.retries`) is recorded as flaky.
A `before` or `after` hook that fails is recorded as a failed execution named after the hook, and
a test that never ran because of it is skipped, not failed, as with an
[Allure import](/guide/cli#flakemetry-allure-directory). WebdriverIO commands become spans of the
test, so a WebdriverIO test has a trace on its page.

WebdriverIO runs each spec file of each capability in its own worker, and each worker sends a batch
of its own under its own key, so one CI run arrives as many batches and none replaces another.
WebdriverIO waits for a worker's upload for up to `reporterSyncTimeout`, 5 seconds by default; raise
it if your uploads take longer. With `FLAKEMETRY_OUTPUT_FILE` set, each worker writes its own file,
`flakemetry-results-0-0.json`, `flakemetry-results-1-0.json` and so on. A spec file that
`specFileRetries` runs again keeps its worker id, so its next batch goes to
`flakemetry-results-0-0-retry1.json`, and no file is overwritten. A later step uploads them one by
one:

```bash
for file in flakemetry-results-*.json; do npx @flakemetry/cli upload "$file"; done
```

WebdriverIO's own repeat argument, `it('...', fn, timeout, 2)`, which is the only way to retry a
Jasmine spec, runs the function again inside one test and tells no reporter about the failed tries,
so a test it rescued arrives as one pass. `specFileRetries` runs the spec file again in a new
worker, so each try arrives as a batch of its own.

## pytest

::: warning Not on PyPI yet
`pytest-flakemetry` is not published, so `pip install pytest-flakemetry` will not resolve.
Install it from the repository until it is:

```bash
pip install "git+https://github.com/AKogut/flakemetry@main#subdirectory=packages/pytest-flakemetry"
```

Everything below works the same either way. If you would rather not install from git, a
pytest suite can also report through [JUnit XML](/guide/junit).
:::

```bash
pip install pytest-flakemetry
```

The plugin registers itself — there is nothing to add to `conftest.py`.

### Retries

A retry needs [`pytest-rerunfailures`](https://pypi.org/project/pytest-rerunfailures/):

```bash
pytest --reruns 2
```

Every try is an execution of its own, with its own error, start and duration. A test that passes on
a retry is flaky, and the error of the try before it is kept. A setup or a teardown that fails is
a failure of that try.

With [`pytest-xdist`](https://pypi.org/project/pytest-xdist/) the run is sent once, by the process
that started the workers, with the tests of all of them. A test that kills its worker is recorded as
a failure of that test, and as a failed try when it is retried.

The run is passed or failed as pytest's exit code says, so one whose only failures passed on a rerun
is passed, and one you interrupt is failed. A try that was cut short is left out, and the tries
before it stay.

### Errors

The message of an error is the one pytest gives: the assertion with the values it compared, or the
exception with its text. It is put on one line and cut at 1,000 characters, and the stack keeps the
whole text. The message is the same with every `--tb` style, and it stays the same when the test
moves to another line. When a test and its teardown both fail, the error is the one of the test.

### In CI

The commit, the branch, the pull request and the CI run are read on GitHub Actions, GitLab CI,
CircleCI and Jenkins. Anywhere else set `FLAKEMETRY_COMMIT_SHA` and `FLAKEMETRY_BRANCH`, or every run
lands on the commit `0000000` and the branch `local`. The score then has no commit to compare such
runs by, and bisect leaves them out.

The [shard](#sharded-suites) of a job comes from the first of these that is set:

- `--splits` and `--group` of [`pytest-split`](https://pypi.org/project/pytest-split/), or
  `--num-shards` and `--shard-id` of [`pytest-shard`](https://pypi.org/project/pytest-shard/)
- `FLAKEMETRY_SHARD_INDEX` and `FLAKEMETRY_SHARD_TOTAL`
- the parallel job variables of GitLab CI and CircleCI

A shard that got no tests is sent too, so the pull request comment and the gate do not wait for it.
pytest ends such a job with exit code 5, and its run is failed like the job.

In a matrix over Python versions, set [`FLAKEMETRY_VARIANT`](#variants) in each job to score a test
separately on each version.

### Parameters

Parameterized cases keep their values as structured params. Each set of values has its own history
and score, and the test's page lists the sets of one test side by side.

A string, a number, a boolean or `None` is stored as its text. Any other value, such as an object or
a function, is stored as the id pytest gives the case, the part in brackets in `test_login[admin]`.
An id that pytest makes up, like `user0`, counts the position in the list, so a case added above
moves it. Give such cases their own ids to keep their history:

```python
@pytest.mark.parametrize("user", [User(admin=True), User()], ids=["admin", "guest"])
```

When the values of two cases read the same, such as `1` and `"1"`, the second one gets one more
param, `duplicate no.`, and stays a test of its own.

### The root directory

A test is known by its path from pytest's
[root directory](https://docs.pytest.org/en/stable/reference/customize.html#finding-the-rootdir), so
it is the same test from whichever directory you start pytest. What fixes the root is a config file:
`pytest.ini`, `pyproject.toml` with a `[tool.pytest.ini_options]` table, `tox.ini` or `setup.cfg`.
Without one the root is the closest directory above both the place you start from and the paths you
pass, so the same test started from two directories is stored twice.

Write `--flakemetry-output=results.json` with the `=`. pytest looks for the root before it knows the
options of plugins, so it takes a file given after a space for one of the paths.

### Files that do not load

A file that cannot be imported is a failed execution called `(failed to load)`, with its error, and
the run is sent even when it has no tests. A `conftest.py` deeper in the project counts as such
a file. One that pytest reads before it starts stops it with exit code 4 before any plugin can
report, so nothing is sent. Those are the ones in the root, in a `test*` directory right under it and
in a directory you name on the command line.

An internal error of pytest, or workers that disagree on the list of tests, is a failed execution
called `(error outside the tests)`. It fails the run, also when pytest-xdist exits with 0 after it.

### Size

A run over 8 MB or 5,000 executions is sent in parts, as in [Large runs](#large-runs), and all the
tries of a test stay in one part. When one test alone is over 8 MB with all its tries, its error
texts are cut at 100,000 characters, or shorter if that is not enough, and one line on stderr says
so. The results file holds the whole run. `flakemetry upload` cuts that file in other places than the
plugin does, so send a run over 8 MB one way or the other, not both.

### What it does not do

- It sends results only: no screenshots or other artifacts, no trace of a test, and no CODEOWNERS or
  notification routing.
- It sees the tries of `pytest-rerunfailures` only. With another plugin that retries, such as `flaky`
  or `pytest-retry`, a test arrives once, as its last try.

## The status of a run

The status of a run in Flakemetry is the one the runner gave it. A run that went green because a
retry rescued a test is stored as passed, and the first try is still there as a failed attempt.

A run can also fail with every test green: a file that does not load, a hook that throws, an error
nobody caught. The Playwright, Vitest, Jest and WebdriverIO reporters record such a failure as one
more failed execution, so the run shows why it is red:

| Title | What it is |
| --- | --- |
| `(failed to load)` | Vitest and Jest: the test file could not be loaded, or holds no tests |
| `(error outside the tests)` | A hook that threw outside a test, an unhandled error, a global setup or teardown. In Playwright and WebdriverIO also a file that did not load |

It stands under the file it came from, or under the Playwright config file when the error names no
file. Its suite starts with the path of that file, so each file has a history of its own. WebdriverIO
does not give a reporter the error of a spec file that did not load, so the execution says only that,
and the output of the worker has the reason. A failed hook that a runner reports as a test keeps the
name the runner gave it.

Some failures no reporter can see. A Jest `globalSetup` that throws ends the run before the reporter
starts, so no run is stored. A Jest or Vitest global teardown and the coverage thresholds of both
fail after the reporter has finished, so the run is stored without them.

Listing the tests is not a run. `playwright test --list`, `pytest --collect-only` and the dry run of
Mocha in WebdriverIO, `mochaOpts.dryRun`, send nothing and leave the last results file as it was. In
Playwright and WebdriverIO a file that does not load is still recorded.

## Variants

The same test on two browsers is two sets of evidence. A test that always fails on WebKit is not
flaky because it passes on Chromium, so each variant keeps its own identity, score and history.

- **Playwright, Vitest and Jest** record the project as the variant whenever the config has more
  than one, using the project's name, or `displayName` on Jest. A single-project config records
  none, so its identities and history stay as they are.
- **WebdriverIO** records the capability as the variant whenever the config has more than one: its
  `flakemetry:variant` if it has one, otherwise its `platformName` with its `browserName` or
  `appium:deviceName`, such as `Android Pixel 8`. Two capabilities that read the same get their
  position, `chrome (2)`. A config with one capability records none, unless that capability sets
  `flakemetry:variant`.
- **Anything else** sets it for the run:

```bash
FLAKEMETRY_VARIANT=ios npx wdio run wdio.ios.conf.ts
FLAKEMETRY_VARIANT=live npx vitest run
FLAKEMETRY_VARIANT=api-35 npx @flakemetry/cli junit results.xml
npx @flakemetry/cli import ./archive --variant api-35
```

The variant is a parameter called `variant`, so it appears in the variants table on the test page.
All the parameters of a test stand next to its title, on the board as well as in the PR comment, the
gate, the messages and the issue of the [tracker](/guide/tracker): `logs in · webkit`, or
`test_login · browser="firefox"`.

Adding a variant to a test that had none starts a new identity, because the evidence really is
different. The old history stays on the old identity.

### Comparing one test case across variants

When several runners work through one catalogue of test cases, each names the test its own way.
Put the id in the title and Flakemetry reads `TC-AUTH-001 — Successful login`,
`test_TC_AUTH_001_validLogin` and `TC_AUTH_001_successfulLogin` as one test case: `TC`, letters
and digits, separated by `-` or `_`.

As soon as one id appears on two variants, the project gets a **Test cases** page. It has one row
per test case, the most trouble first, and one column per variant, showing how many runs passed,
failed and passed on retry, with a link to the test. A retried test counts once per run, and
failures the score sets aside, such as those from a run where most of the suite failed together, are
left out here too.

The page reads the project's latest runs, up to 500 and up to 50,000 test executions, whichever
comes first, so a large suite covers fewer runs. It says how many runs it covers and when older
runs are not included.

## Sharded suites

A suite split across parallel jobs sends one run per shard. In CI the key says which shard it is,
and every reporter ends it with a digest of the results, for example
`github_actions-9000001-1-shard2-3f9a1c0b7d42`. So two jobs with the same shard number, such as
shard 2 in Chromium and shard 2 in WebKit, send two runs, and each keeps its own attachments. A
matrix without shards works the same way. There is nothing to set. A run with no tests has nothing
to digest, so its key has no digest.

Delivering the same results twice stores them once. The server compares content as well as the
key, so a batch with different results is kept even when its key repeats, which also protects
reporters published before this behaviour. With `FLAKEMETRY_IDEMPOTENCY_KEY` you choose the key
yourself and it gets no digest. Give every job its own, because attachments are stored under it.

The reporters work out the shard on their own:

| Runner | Where the shard comes from |
| --- | --- |
| Playwright | `--shard=2/4` or `shard` in the config |
| Vitest | `--shard=2/4` |
| Jest | `--shard=2/4` |
| WebdriverIO | `--shard=2/4` or `shard` in the config |
| pytest | `--splits=4 --group=2` of `pytest-split`, or `--num-shards=4 --shard-id=1` of `pytest-shard` |
| GitLab CI, CircleCI | the platform's parallel job variables, for any runner |

When a suite is split some other way, for example a hand-built matrix that passes each job
its own file list, set `FLAKEMETRY_SHARD_INDEX` and `FLAKEMETRY_SHARD_TOTAL` (1-based) in
each job. The runner's own shard wins over these, and they win over CI detection.

The pull request comment and the gate wait until every shard of the CI run has come, and say which
one has not. Run them once, [in a job after the shards](/guide/github-action#sharded-suites).

## Large runs

The server takes up to 8 MB in one request
([all the limits](/guide/usage-and-limits#what-one-run-may-carry)). The reporter knows the size of a
run before it sends it. A larger run goes out in several OTLP exports, and the server puts them
together into one run. This is also how it goes with `FLAKEMETRY_TRANSPORT=json`, because one JSON
request has to hold the whole run. `FLAKEMETRY_COMPRESSION=gzip` makes the requests smaller on the
wire but does not raise the limit, since the server counts the unpacked size.

A run over 5,000 executions, 100,000 spans or 24 MB of results is sent in parts, each stored as its
own run with `-part1`, `-part2` and so on at the end of its key. All the attempts of one test stay in
the same part. The parts share the CI run id, so the PR comment, the gate and the scores read them as
one CI run, as they do with shards. Outside CI the key of the run takes the place of that id.

No test is left out because of its size. When one test alone is over 8 MB, the steps that do not fit
are left out, and so is the end of an error text longer than 100,000 characters. One line on stderr
says how many.

The results file always holds the whole run, and `flakemetry upload` cuts it the same way, so a run
the reporter has already sent is still recognised.

## A slow or silent server

A reporter never holds your test run for longer than its budget, and it never changes the exit code.

| Variable | Option | Default | What it limits |
| --- | --- | --- | --- |
| `FLAKEMETRY_REQUEST_TIMEOUT_MS` | `timeoutMs` | `30000` | One request. Each whole megabyte it uploads adds a second, so a large video has time to arrive |
| `FLAKEMETRY_DELIVERY_BUDGET_MS` | `budgetMs` | `300000` | Everything the reporter sends after the tests end |

Artifacts, CODEOWNERS, notification routing and buffered runs go first and may use half of the
budget. The run itself has the rest. A server that does not answer one request in time is not asked
for the rest of those, only for the run, so a server that never answers costs two timeouts at most:
one minute by default.

What is not sent is skipped, with one line on stderr that names it. Set `FLAKEMETRY_BUFFER_DIR` to
keep such a run on disk and send it with the next one.

A run counts as sent only when the answer is one that Flakemetry or another OTLP receiver gives. The
login page of a proxy is not, even with the status 200: the run is sent again as JSON, and kept in
`FLAKEMETRY_BUFFER_DIR` when that fails too. A run in that directory stays there until it is sent.

## What a reporter sends

Each reporter maps its framework's results onto the shared OTel test conventions —
file path, suite, title, parameters, status, attempts, duration, and error details — and
hands them to the SDK for delivery. Identity and fingerprint are computed **server-side**
from `filePath + suite + title + params`, so the same test keeps one identity no matter
which framework produced it. See [OTel test conventions](/concepts/otel-conventions) for
the span and attribute model.

Beyond the run itself, the JavaScript reporters also sync project context best-effort: test
artifacts (screenshots, video, traces), CODEOWNERS for [code ownership](/guide/team#code-owners),
and notification routing from `flakemetry.yml`. Uploading a results file later, with the GitHub
Action or `flakemetry upload`, sends the results and the artifacts. CODEOWNERS and the routing are
sent only by the reporter itself, so for those the step that runs the tests needs
`FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN`. Doing both is safe: the server recognises the second
copy of a run and stores it once, and artifacts the reporter has sent are not sent again.
