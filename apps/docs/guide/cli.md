# CLI

`@flakemetry/cli` sends results and inspects configuration from any CI provider or a local
shell. Run it with `npx @flakemetry/cli <command>`, or install it as a dev dependency, which adds
the `flakemetry` command to the scripts in your `package.json`.

All commands read `FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` from the environment. `--endpoint`
and `--token` override them on every command but `doctor` and `config`, which report what the
environment and `flakemetry.yml` give. `flakemetry report` and `flakemetry discord` use
neither: they talk to no Flakemetry server.

When Flakemetry is served under a path of a shared address, put the path in the endpoint, as in
`https://tools.example.com/flakemetry`. Every command and every reporter keeps it.

## `flakemetry run -- <command>`

Runs a test command, sends its results with their screenshots, videos and traces, and exits with
the command's own code.

```bash
flakemetry run -- pnpm test
```

The options of `run` go before the `--`. Everything after it goes to the command as it is, also a
second `--`, so `flakemetry run -- npm test -- --grep login` runs `npm test -- --grep login`. The
first `--` can be left out, but then `run` takes `--file`, `--endpoint`, `--token` and `--help` for
its own wherever they stand.

There is nothing else to set. `run` gives the reporter a temporary results file through
`FLAKEMETRY_OUTPUT_FILE`, uploads it when the command ends and removes it. With
`FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` in the environment the reporter sends the run itself,
and `run` leaves that to it.

To keep the file, name it with `--file` or set `FLAKEMETRY_OUTPUT_FILE`. `run` then uploads that
file, and the server stores a run once even when the reporter has sent it too. Only a file the
command wrote counts, so results left by an earlier command are not sent again. When WebdriverIO
writes [a file for each worker](/guide/reporters#webdriverio), all of them are uploaded.

Two setups need the endpoint and the token in the environment, so that each reporter sends its own
run:

- **A command that runs several suites**, such as `pnpm -r test`. The suites would write the same
  file, and only the last one would be left to upload.
- **A task runner that hides variables from its tasks**, such as Turborepo in its strict mode. Let
  it pass `FLAKEMETRY_*` through, or the reporter sees neither the file nor the endpoint.

Two guarantees, and they are the reason to use this over two separate steps:

- **The wrapped command's exit code is the exit code.** A failing suite still fails the build. A
  command that cannot be started ends with 127, or 126 when its file may not be executed, and
  stderr says why.
- **An upload problem never changes that.** A dead endpoint, an expired token or a network
  blip warns on stderr and leaves the build's verdict alone. Observability must not become a
  source of CI failures.

Results are uploaded whether the suite passed or failed — they are most worth having when it
failed.

If the command passes and no results file exists, it says so and does nothing. Wrapping a suite
whose reporter is not configured yet is ordinary, not an error.

If the command fails without writing results, for example because a readiness check stopped it or
the device never started, the run is reported as failed with no tests, so the worst nights do not
look like nights nobody ran anything. The exit code is still the command's.

When a CI job is cancelled, `run` passes SIGTERM, SIGINT or SIGHUP on to the command, waits for it
to end and uploads the results it wrote. Then it exits with 143, 130 or 129, whatever the code of
the command was. A command that is still running 10 seconds after the signal is killed. Ctrl+C in a
terminal reaches the command without `run`, so the command has as long as it needs, and the 10
seconds start with the second Ctrl+C. A command that was stopped before it wrote any results is not
reported as a failed run. On Windows only Ctrl+C works like this.

A `flakemetry.yml` that does not parse or validate does not stop the command either. `run` names
the problem on stderr, carries on without the file, and still exits with the command's code:

```
flakemetry: ignoring the config — /work/web/flakemetry.yml is not valid YAML:
  - line 3, column 1: Tabs are not allowed as indentation
```

## `flakemetry flaky`

Lists flaky tests for the project, worst first. A test that never failed and never needed a retry is
not one of them, and `--all` shows it too. Needs a token with the **`read`** scope — see
the [read API](/reference/api).

```bash
flakemetry flaky --limit 10
flakemetry flaky --quarantined
flakemetry flaky --min-score 0.7 --owner @acme/web
flakemetry flaky --all
flakemetry flaky --json | jq '.[] | select(.score > 0.8) | .title'
```

`--quarantined` is filtered on the server before `--limit`, so `--limit 10 --quarantined` lists
up to ten quarantined tests, also those a person quarantined before any failure. The last column of each row is the test's id, which is what
`flakemetry quarantine` takes.

`--json` prints the same tests with every field the API gives, for scripting.

The command exits `1` when it has no list to show: the token is refused, the server does not answer
within 30 seconds, or something else answers in its place, such as the login page of a proxy.
`flakemetry quarantine` does the same.

## `flakemetry quarantine`

Quarantines a test so it stops failing the build, releases one, or hands it back to the
scorer. Needs a token with the **`quarantine`** scope: tick **quarantine** when you create one on
the **Ingest tokens** page.

```bash
flakemetry quarantine <testIdentityId> --reason "known bad, tracked in JIRA-123"
flakemetry quarantine <testIdentityId> --release
flakemetry quarantine <testIdentityId> --auto
```

`--json` prints the state after the call as `quarantined`, `override` and `changed`, or
`{"error": "…"}` with exit code `1` when the call failed.

Its own scope, deliberately. Quarantining is the one call that can hide a real regression, so
neither a token that reads a dashboard nor the one pasted into every CI job in the company
gets to make that decision.

**A person's decision sticks.** While a test is quarantined or released by hand, the scorer
stops moving it — in both directions. Otherwise the next run would silently undo you: a
manually quarantined test that the scorer does not consider flaky gets released, and a
manually released test that it does gets quarantined again.

`--auto` gives the test back. The current state is left alone and the scorer takes over from
the next run: the cooldown that decides when a quarantined test is safe to release needs run
history, and guessing here would be a second copy of that rule, free to drift from the first.

## `flakemetry gate`

Asks for the gate verdict of a commit and fails the build on a new failure, from any CI. It is
the same verdict the [GitHub Action](/guide/github-action#the-quality-gate) reads: the run for
the commit is compared with the base branch, and a test that already flakes there, or is
quarantined, does not block. Needs a token with the **`ingest`** or the **`read`** scope, so the
token that uploads is enough.

```bash
flakemetry gate --base main
flakemetry gate --commit "$CI_COMMIT_SHA" --base main --strictness any
flakemetry gate --base main --markdown > gate.md
flakemetry gate --base main --json | jq '.newFailures'
```

```
flakemetry: gate blocked against main — 1 new failure(s), 1 known flake(s)
  new failure   n/a  logs in  e2e/login.spec.ts
  known flake  0.62  adds to cart  e2e/cart.spec.ts
```

Each test is a new failure, a known flake or quarantined, with its flaky score and its file.

- `--commit` is the commit the run was uploaded under. Without it the command reads
  `FLAKEMETRY_COMMIT_SHA`, then the variable of the CI provider it detects (GitHub Actions, GitLab
  CI, CircleCI, Jenkins), which is where the upload took the commit from.
- `--base` is the branch to compare against, or `FLAKEMETRY_BASE_BRANCH`. It is never guessed.
- `--strictness` is `new` by default, which blocks on new failures only. `any` blocks on known
  flakes too, and `off` only reports. Any other value is refused before a request is made.
- `--retries` is how many times to ask while results of the commit are still to come, 3 seconds
  apart, 10 by default. The command stops asking as soon as everything has come. It waits 30 seconds
  for each answer, and after three requests without one it stops asking.
- `--markdown` prints the comment the server rendered and `--json` prints the gate object, both
  unchanged. Posting the comment to a merge request is left to the pipeline.

The exit code is the verdict: `1` when the gate blocks, `0` when it passes. When there is no
verdict, because the endpoint or the token is not set or the endpoint is wrong, no commit or base
branch is named, the run is not processed after the retries, the token is refused or the server
fails, the command prints one line on stderr and exits `0`, so a problem with Flakemetry does not
fail the build. Pass `--fail-on-error` to exit `1` instead.

### When results are still to come

The server knows which results of a commit it has accepted and not processed yet, and which shards
of a sharded run have not come at all. The command waits for both. When something is still missing
after the last retry, the gate is `incomplete` instead of `passed`, and stderr says what is missing:

```
flakemetry: gate incomplete against main — 0 new failure(s), 0 known flake(s)
flakemetry: no gate verdict — shard 3 of 4 has not arrived (raise --retries to wait longer)
```

| What has come | Exit code | With `--fail-on-error` |
| --- | --- | --- |
| Everything, and nothing blocks | `0` | `0` |
| Not everything, and nothing blocks so far | `0` | `1` |
| A failure that blocks, with or without the rest | `1` | `1` |

A batch that the server could not process is named too, but the command does not wait for it,
because it will not come. `--json` has the same facts in `progress`.

Run the gate once, in a job after all the shards, as in the
[example for GitHub Actions](/guide/github-action#sharded-suites). A suite that is not sharded waits
only for its own results. The command needs a server that reports the progress. With an older one it
takes the first verdict it gets.

In GitLab CI, with `FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` set as CI/CD variables:

```yaml
e2e:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  script:
    # The gate decides the job: a known flake no longer fails it, a new failure does.
    - npx @flakemetry/cli run -- npx playwright test || true
    - npx @flakemetry/cli gate --base "$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
```

## `flakemetry report [files...]`

Reads the result files of one run and writes an interactive [HTML report](/guide/html-report) that
opens with no server.

```bash
flakemetry report results/
flakemetry report --suite "Web=results/web" --suite "API=junit.xml" --title "Nightly regression"
flakemetry report results/ --history earlier-results/ --output public/report
```

It reads the same three formats as [`flakemetry discord`](#flakemetry-discord-files), and joins the
tries of a test in the same way.

| Option | Meaning |
| --- | --- |
| `--suite "<name>=<path>"` | A suite and its file, folder or quoted glob. Repeat it for more suites, or repeat a name to give one suite several paths |
| `--history <path>` | Results of earlier runs: a file, a folder or a quoted glob. Repeat it for more, and write `"<name>=<path>"` for the history of one suite. The newest 50 runs are shown |
| `--output <folder>` | Where to write the report. `flakemetry-report` by default |
| `--title <text>` | What ran. `Test run` by default |
| `--no-artifacts` | Leave out the screenshots, videos and traces |

The exit code is `0` when the report is written, whatever the tests did, and `1` when there is nothing
to write it from. A file that cannot be read is named on stderr and in the report, which then says that
results are missing. In GitHub Actions
the report links the run and the commit it was made in.

## `flakemetry discord [files...]`

Reads the result files of one run and posts one message about it to Discord. It needs no
Flakemetry server, only a [webhook](/guide/notifications#discord) in `FLAKEMETRY_DISCORD_WEBHOOK`.

```bash
flakemetry discord results/run.json
flakemetry discord --title "Nightly regression" \
  --suite "Web=results/web" --suite "API=junit.xml" --suite "iOS=results/ios/*.json"
flakemetry discord --suite "Web=results/web" --dry-run   # print the message, send nothing
```

It tells three formats apart by their content: the files the Flakemetry reporters write, JUnit XML,
and the output of `xcrun xcresulttool get test-results tests`.

| Option | Meaning |
| --- | --- |
| `--suite "<name>=<path>"` | A suite and its file, folder or quoted glob. Repeat it for more suites, or repeat a name to give one suite several paths |
| `--title <text>` | What ran. `Test run` by default |
| `--history-url <url>` | A link to the history of the tests |
| `--only-failures` | Post only when a test failed or was flaky, or when results are missing |
| `--dry-run` | Print the message and send nothing. Needs no webhook |
| `--fail-on-error` | Exit `1` when the message could not be sent |

The message has a line per suite, the failed tests grouped by the first line of their error, the
flaky tests, and links to the GitHub Actions run and the commit. It turns red when a test failed,
and also when a suite has no results, a file cannot be read, or a run did not pass although no test
failed, which is what a global timeout looks like.

- **The last attempt decides.** A test that failed and then passed is flaky. WebdriverIO writes a
  second try of a spec file to its own `…-retry1.json`, and those files are read as one.
- **The first error is named too.** A flaky test stands with the error of its first failed try. So
  does a failed test whose tries failed for different reasons, because the last error is often only
  a result of the first.
- **A folder or a glob** reads the `.json` and `.xml` files it finds. When some of them come from a
  Flakemetry reporter, the others are left out, because they usually hold the same run, and stderr
  names them. Give a suite of its own to results that are not a copy.
- **Secrets and personal data** are scrubbed from test names and errors before anything is cut to
  Discord's limits. Nothing in a message can ping anyone.
- **The webhook** must be a `https://discord.com/api/webhooks/…` or
  `https://discordapp.com/api/webhooks/…` URL. It is never printed and has no option, because an
  option ends up in logs.

Without the variable, as in a run from a fork or by Dependabot, the command says so in one line and
exits `0`. It also exits `0` when Discord refuses the message, unless you pass `--fail-on-error`. A
wrong option exits `1`. When Discord asks it to slow down, the command waits up to a minute and
tries once more.

## `flakemetry doctor`

Checks the configuration file, the endpoint, whether it answers, and what the token is
allowed to do.

```
✓ config: found /work/web/flakemetry.yml
! config keys: these keys in flakemetry.yml take no effect:
  flaky.threshold — set it on the Policy page (Flaky threshold) or with FLAKEMETRY_FLAKY_THRESHOLD
  ignore — it has no equivalent, and every test that reports is analysed
✓ endpoint: https://flakemetry.internal
✓ reachable: answered 200
✓ token: present (fmk_…037e)
✓ ingest scope: uploads are allowed
! read scope: not granted — queries will be refused
✓ quarantine scope: not granted — only flakemetry quarantine needs it
```

The token is always redacted: this is the command people paste into a chat when something is
wrong.

`config keys` appears when `flakemetry.yml` sets keys that validate but are never sent to the
server, and says where each setting lives instead. See
[Keys with no effect](/reference/configuration#keys-with-no-effect). With `--json` the check
lists them under `keys`, each with its `key`, `value` and `instead`.

`doctor` asks the server which scopes the token carries and prints one line for each. A missing
**ingest** or **read** scope and keys that take no effect are warnings, not failures, and `doctor`
still exits `0` — an upload-only token is a perfectly good CI setup, and failing would break the
pipeline that has one. A missing **quarantine** scope is not a warning, because only
`flakemetry quarantine` needs it. A config file that does not parse or validate, a missing
endpoint, an unreachable server or a rejected token exit `1`.

A server older than `GET /v1/token` cannot list the scopes. `doctor` then tries one query and
prints a single `read scope` line, which says whether queries are allowed and nothing about
uploads.

A config file that does not parse or validate is a failed `config` check that names each problem.
The other checks still run, taking the endpoint from `FLAKEMETRY_ENDPOINT` because the file's
cannot be read:

```
✗ config: /work/web/flakemetry.yml is not valid YAML:
  - line 3, column 1: Tabs are not allowed as indentation
✓ endpoint: https://flakemetry.internal
✓ reachable: answered 200
✓ token: present (fmk_…037e)
✓ ingest scope: uploads are allowed
! read scope: not granted — queries will be refused
✓ quarantine scope: not granted — only flakemetry quarantine needs it
```

## `flakemetry upload [file]`

Uploads a reporter output file (default `flakemetry-results.json`) — the JSON a native
reporter writes when `FLAKEMETRY_OUTPUT_FILE` is set. Use this to split the test step from
the delivery step in CI.

```bash
FLAKEMETRY_OUTPUT_FILE=flakemetry-results.json npx playwright test
flakemetry upload flakemetry-results.json
```

Screenshots, videos and traces named in the file are sent with it, so upload from the checkout the
tests ran in, before they are cleaned up. A file over 50 MB, one that is gone and one outside the
repository are left out, and the command says how many. When the storage refuses a file, the command
says what it answered, such as `403: SignatureDoesNotMatch` for a wrong key.

Hidden files and anything in a
hidden folder are never sent, except from the folders test runners write to: `.playwright`, `.vitest`
and `.vitest-attachments`. A problem with an artifact does not stop the results.

A file with more than 5,000 executions is sent [in parts](/guide/reporters#large-runs).

The upload is skipped (not failed) when no endpoint or token is set, so it is safe to leave
in a pipeline that sometimes runs without credentials.

When the server refuses the results, the line on stderr has the status, the error and the first field
that is wrong. Pass `--fail-on-error` to make the step exit non-zero on a delivery failure; by default
it never breaks the build.

## `flakemetry junit [file]`

Parses a JUnit XML report (default `junit.xml`) and uploads it — the path for any runner
without a native reporter. See [Any runner via JUnit XML](/guide/junit).

```bash
pytest --junitxml=junit.xml
flakemetry junit junit.xml
flakemetry junit junit.xml --root-dir /app   # the folder the tests ran in, when it is not this one
```

Absolute paths in the report are stored relative to the current folder, or to `--root-dir`. See
[Paths in a report](/guide/junit#paths-in-a-report).

A report that cannot be read, has no test cases or cannot be delivered is one line on stderr that
says why. The command still exits `0`, so it never breaks the build. Pass `--fail-on-error` to make
it exit `1` instead.

## `flakemetry allure [directory]`

Uploads a directory of Allure results, `allure-results` by default. Every attempt of a retried test
is kept, and a test that failed and then passed is recorded as flaky.

```bash
flakemetry allure allure-results/ios
```

Pass `--fail-on-error` to make the step exit non-zero on a delivery failure; by default it
never breaks the build.

## `flakemetry xcresult <file>`

Uploads the JSON from `xcrun xcresulttool get test-results tests`, keeping every repetition from
`-retry-tests-on-failure`. See [Any runner](/guide/junit#xcuitest).

```bash
xcrun xcresulttool get test-results tests --path Test.xcresult > xcuitest-tests.json
flakemetry xcresult xcuitest-tests.json
```

Pass `--fail-on-error` to make the step exit non-zero on a delivery failure; by default it
never breaks the build.

## `flakemetry import <directory>`

Seeds history from an archive of JUnit XML reports, so the flaky board is useful on the
first day instead of after a fortnight of new runs.

```bash
flakemetry import ./ci-artifacts --dry-run   # see what would be sent
flakemetry import ./ci-artifacts
flakemetry import ./espresso-reports --variant api-35   # reports from one browser, platform or target
flakemetry import ./ci-artifacts --root-dir /home/runner/work/app/app   # the folder the tests ran in on CI
```

Every `.xml` file under the directory becomes one run:

- **Ordered oldest first.** Scoring is incremental and stamps first-seen dates as it goes,
  so a newest-first import would date every test to the end of its own history.
- **Each report gets its own commit**, derived from the report's bytes. Scoring reads
  "same commit, different result" as a flakiness signal, and one shared sha across months
  of history would manufacture that signal for every test in the archive.
- **Re-running is safe.** Idempotency keys are derived from each file's path and contents,
  so an interrupted import resumes and a repeated one changes nothing.
- **Timestamps** come from the manifest, then the report's `timestamp` attribute, then the
  file's modification time. A date before the year 2000 or more than a day ahead of now is passed
  over, and the next one is taken.

Reports carry no commit or branch of their own. `--branch` names the branch for all of them, `main`
by default. When you know more, pass a manifest. Each entry can set any of the three:

```json
{
  "ci-artifacts/2026-05-01.xml": {
    "commitSha": "9fceb02",
    "branch": "main",
    "startedAt": "2026-05-01T06:00:00Z"
  }
}
```

```bash
flakemetry import ./ci-artifacts --manifest history.json
```

One bad report does not stop the others. Each report that is not imported is named on stderr with
the reason. One that cannot be read or has no test cases is skipped, and the command still exits `0`
when the rest arrive. It exits `1` when a report could not be delivered, when there is nothing to
import, or when the directory or the manifest cannot be read.

## `flakemetry config`

Prints the config file in use (if any), whether a token is present (redacted), and the values
in force after the file and the environment are merged: `endpoint` and `notifications`, the only
two keys that take effect from the file.

```bash
flakemetry config
flakemetry config --json
```

With a file that also sets `flaky.threshold`, it prints:

```
config file: /work/web/flakemetry.yml
token: fmk_…037e
in force:
{
  "endpoint": "https://flakemetry.internal",
  "notifications": {
    "channels": []
  }
}
flakemetry: these keys in flakemetry.yml take no effect:
  flaky.threshold — set it on the Policy page (Flaky threshold) or with FLAKEMETRY_FLAKY_THRESHOLD
```

The last two lines go to stderr, and only when the file sets keys that take no effect. With
`--json` stderr stays quiet and those keys are listed under `withoutEffect` instead:

```json
{
  "configPath": "/work/web/flakemetry.yml",
  "config": {
    "endpoint": "https://flakemetry.internal",
    "notifications": {
      "channels": []
    }
  },
  "withoutEffect": [
    {
      "key": "flaky.threshold",
      "value": 0.7,
      "instead": "set it on the Policy page (Flaky threshold) or with FLAKEMETRY_FLAKY_THRESHOLD"
    }
  ],
  "tokenPresent": true
}
```

## When `flakemetry.yml` is wrong

A config file that is not valid YAML, or that sets a value the schema rejects, is reported on
stderr with each problem it found, and the command exits `1`. A parse error names the file, the
line and the column:

```
flakemetry: /work/web/flakemetry.yml is not valid YAML:
  - line 3, column 1: Tabs are not allowed as indentation
```

```
flakemetry: invalid flakemetry configuration:
  - flaky.threshold: Too big: expected number to be <=1
```

That is what `config` does, and what `upload`, `junit`, `allure`, `xcresult`, `import`, `flaky`,
`quarantine` and `gate` do when they need the endpoint from the file. With `--endpoint` or
`FLAKEMETRY_ENDPOINT` set they do not read it. `doctor` reports the problem as a failed `config`
check, and `run` names it and runs the command anyway.
