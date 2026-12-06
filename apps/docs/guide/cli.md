# CLI

`@flakemetry/cli` sends results and inspects configuration from any CI provider or a local
shell. Run it with `npx flakemetry <command>` or install it as a dev dependency.

All commands read `FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` from the environment;
`--endpoint` and `--token` override them.

## `flakemetry run -- <command>`

Runs a test command, uploads whatever the reporter wrote, and exits with the command's own
code.

```bash
flakemetry run -- pnpm test
```

Two guarantees, and they are the reason to use this over two separate steps:

- **The wrapped command's exit code is the exit code.** A failing suite still fails the build.
- **An upload problem never changes that.** A dead endpoint, an expired token or a network
  blip warns on stderr and leaves the build's verdict alone. Observability must not become a
  source of CI failures.

Results are uploaded whether the suite passed or failed — they are most worth having when it
failed.

If no results file exists, it says so and does nothing. Wrapping a suite whose reporter is not
configured yet is ordinary, not an error.

If the command fails without writing results, for example because a readiness check stopped it or
the device never started, the run is reported as failed with no tests, so the worst nights do not
look like nights nobody ran anything. The exit code is still the command's.

A `flakemetry.yml` that does not parse or validate does not stop the command either. `run` names
the problem on stderr, carries on without the file, and still exits with the command's code:

```
flakemetry: ignoring the config — /work/web/flakemetry.yml is not valid YAML:
  - line 3, column 1: Tabs are not allowed as indentation
```

## `flakemetry flaky`

Lists flaky tests for the project, worst first. Needs a token with the **`read`** scope — see
the [read API](/reference/api).

```bash
flakemetry flaky --limit 10
flakemetry flaky --quarantined
flakemetry flaky --min-score 0.7 --owner @acme/web
flakemetry flaky --json | jq '.[] | select(.score > 0.8) | .title'
```

`--quarantined` is filtered on the server before `--limit`, so `--limit 10 --quarantined` lists
up to ten quarantined tests. The last column of each row is the test's id, which is what
`flakemetry quarantine` takes.

`--json` prints the rows unchanged, for scripting.

## `flakemetry quarantine`

Quarantines a test so it stops failing the build, releases one, or hands it back to the
scorer. Needs a token with the **`quarantine`** scope.

```bash
flakemetry quarantine <testIdentityId> --reason "known bad, tracked in JIRA-123"
flakemetry quarantine <testIdentityId> --release
flakemetry quarantine <testIdentityId> --auto
```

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

The upload is skipped (not failed) when no endpoint or token is set, so it is safe to leave
in a pipeline that sometimes runs without credentials.

## `flakemetry junit [file]`

Parses a JUnit XML report (default `junit.xml`) and uploads it — the path for any runner
without a native reporter. See [Any runner via JUnit XML](/guide/junit).

```bash
pytest --junitxml=junit.xml
flakemetry junit junit.xml
```

Pass `--fail-on-error` to make the step exit non-zero on a delivery failure; by default it
never breaks the build.

## `flakemetry allure [directory]`

Uploads a directory of Allure results, `allure-results` by default. Every attempt of a retried test
is kept, and a test that failed and then passed is recorded as flaky.

```bash
flakemetry allure allure-results/ios
```

## `flakemetry xcresult <file>`

Uploads the JSON from `xcrun xcresulttool get test-results tests`, keeping every repetition from
`-retry-tests-on-failure`. See [Any runner](/guide/junit#xcuitest).

```bash
xcrun xcresulttool get test-results tests --path Test.xcresult > xcuitest-tests.json
flakemetry xcresult xcuitest-tests.json
```

## `flakemetry import <directory>`

Seeds history from an archive of JUnit XML reports, so the flaky board is useful on the
first day instead of after a fortnight of new runs.

```bash
flakemetry import ./ci-artifacts --dry-run   # see what would be sent
flakemetry import ./ci-artifacts
flakemetry import ./espresso-reports --variant api-35   # reports from one browser, platform or target
```

Every `.xml` file under the directory becomes one run:

- **Ordered oldest first.** Scoring is incremental and stamps first-seen dates as it goes,
  so a newest-first import would date every test to the end of its own history.
- **Each report gets its own commit**, derived from the report's bytes. Scoring reads
  "same commit, different result" as a flakiness signal, and one shared sha across months
  of history would manufacture that signal for every test in the archive.
- **Re-running is safe.** Idempotency keys are derived from each file's path and contents,
  so an interrupted import resumes and a repeated one changes nothing.
- **Timestamps** come from the report's `timestamp` attribute, then the manifest, then the
  file's modification time.

Reports carry no commit or branch of their own. When you know them, pass a manifest:

```json
{ "ci-artifacts/2026-05-01.xml": { "commitSha": "9fceb02", "branch": "main" } }
```

```bash
flakemetry import ./ci-artifacts --manifest history.json
```

Anything unparseable or empty is named on stderr rather than dropped quietly.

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

That is what `config` does, and what `upload`, `junit`, `allure`, `xcresult`, `import`, `flaky`
and `quarantine` do when they need the endpoint from the file. With `--endpoint` or
`FLAKEMETRY_ENDPOINT` set they do not read it. `doctor` reports the problem as a failed `config`
check, and `run` names it and runs the command anyway.
