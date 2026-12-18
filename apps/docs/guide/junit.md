# Any runner via JUnit XML

No native reporter? Any runner that writes **JUnit XML** — pytest, Go, Ruby, JUnit,
PHPUnit, and most others — maps onto the same conventions through the CLI. A JUnit upload
yields the same intelligence as the native reporters: the cases are fed through the same
recorder, so identity, flaky scoring, and history all work identically.

## Upload in two steps

Write the results file with your runner, then upload it:

```bash
pytest --junitxml=junit.xml
npx @flakemetry/cli junit junit.xml
```

The upload reads `FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` from the environment, or you
can pass `--endpoint` and `--token` explicitly.

## Examples by runner

```bash
# pytest
pytest --junitxml=junit.xml && npx @flakemetry/cli junit junit.xml

# Go (with gotestsum; --rerun-fails writes each rerun to the report)
gotestsum --rerun-fails --packages ./... --junitfile junit.xml && npx @flakemetry/cli junit junit.xml

# Ruby (RSpec + rspec_junit_formatter)
rspec --format RspecJunitFormatter --out junit.xml && npx @flakemetry/cli junit junit.xml

# PHPUnit
phpunit --log-junit junit.xml && npx @flakemetry/cli junit junit.xml
```

## How cases are mapped

Each `<testcase>` becomes a test execution, at any depth of nested `<testsuite>` elements:

- **suite** comes from `classname`. A case without one takes the name of its `<testsuite>`, and
  inside nested suites the names from the outermost in: `Cart > When empty`.
- **file path** comes from the `file` attribute, or is derived from a dotted `classname`
  when `file` is absent.
- **status** is `fail` for `<failure>` or `<error>`, `skip` for `<skipped>`, otherwise
  `pass`.
- **duration** is `time` (seconds) converted to milliseconds.
- **error** carries the failure message, type, and text as the stack.
- **start of the run** is the first `timestamp` that can be read.
- **end of the run** is its start and the time the report says the tests took, not the moment of the
  upload. That is the `time` of `<testsuites>`. Without one it is the end of the last `<testsuite>`
  when each has a `timestamp`, or else the times of the suites added up. A suite with no `time` takes
  the sum of its tests.

An empty or unreadable field does not stop the upload:

| In the report | Stored as |
| --- | --- |
| an empty `name` | `(no title)` |
| an empty `classname` with no `file`, as pytest writes for a file it could not import | the name of the `<testsuite>` |
| no `file`, no `classname` and no suite name | the file path `unknown` |
| an empty failure `message` | the first line of the failure's text, or `test failed` |
| a `time` that is missing, negative, not a number or over 24 days | 0 ms |
| no `timestamp` that can be read, or one outside the years 1 to 9999 | the time of the upload |
| suites that start more than 24 days apart | a run as long as its tests took together |

Named, decimal and hexadecimal character references are decoded, so `it&#39;s` is stored as `it's`.

### Retries

Most JUnit writers record only the last result of a retried test. Three write every attempt, and
those attempts become executions of their own:

- **Maven Surefire and Failsafe** with `rerunFailingTestsCount`, and a Gradle report written with
  `mergeReruns`: each `<flakyFailure>` or `<flakyError>` is a failed attempt before the pass, and
  each `<rerunFailure>` or `<rerunError>` is a failed attempt after the first failure.
- **Gradle's test-retry plugin** with the default report, and **`gotestsum --rerun-fails`**: the
  `<testcase>` is written once per attempt.

A `<testcase>` with the same file path, suite and name as an earlier one in the same `<testsuite>`
is its retry only while every earlier attempt failed. After a pass or a skip, the next one with that
name is a test of its own, and so is one in another `<testsuite>`, such as the same test in a second
browser project. Parameterised cases that share a name are told apart only that way: one that
follows a failed one in the same `<testsuite>` reads as its retry. A pass after a failure is
recorded as **flaky**, and the run is judged by each test's last attempt.

An attempt that Surefire folds into its testcase has no time of its own in the report, so it counts
as 0 ms. When a test has both failures and errors among its reruns, the failures are listed first.

Pass `--fail-on-error` if you want the upload step itself to exit non-zero when delivery
fails; by default it never breaks your build. When the server refuses the report, the line on stderr
has the status, the error and the first field that is wrong.

## Allure results

Already writing Allure results? Upload the directory. Allure keeps every attempt of a retried test,
whatever the runner, so this also gives you the retry evidence:

```bash
npx @flakemetry/cli allure allure-results
```

A test that failed and then passed on retry is recorded as flaky, and failed and broken results
both count as failures. A test Allure reports as skipped because a hook failed is recorded as
skipped, since it never ran.

## XCUITest

An `.xcresult` bundle is large and binary. Xcode can write a JSON summary, which keeps every
repetition from `-retry-tests-on-failure`:

```bash
xcrun xcresulttool get test-results tests --path Test.xcresult > xcuitest-tests.json
npx @flakemetry/cli xcresult xcuitest-tests.json
```

The summary holds no start times, so the run is dated when it is uploaded. Upload it from the job
that ran the tests.

`FLAKEMETRY_VARIANT` works with both, the same way as with `flakemetry junit`.

## Uploading without the CLI

If your CI cannot run Node at all, post the report straight to the API — the server parses it
into exactly the same run batch the CLI would have sent:

```bash
curl -X POST "$FLAKEMETRY_ENDPOINT/v1/ingest/junit" \
  -H "Authorization: Bearer $FLAKEMETRY_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "$(jq -n --arg xml "$(cat junit.xml)" '{
        idempotencyKey: "build-\($ENV.CI_RUN_ID)",
        resource: { ciProvider: "other", commitSha: $ENV.COMMIT_SHA, branch: $ENV.BRANCH, trigger: "push" },
        xml: $xml
      }')"
```

The `idempotencyKey` makes the upload safe to retry: replaying the same report under the same
key is deduplicated rather than counted twice. A different report under a repeated key is stored
as its own run. See the [API reference](/reference/api) for the full request schema.

The report is checked before the answer, so `202` means it can be stored. `400` says why it cannot:
`invalid_junit_xml`, `empty_report`, or `invalid_payload` with the fields that are wrong. A report of
more than 5,000 executions is stored in parts of one CI run, as `flakemetry junit` sends it. The runs
list shows each part as a row of its own, as it does for shards.

::: tip Python? Prefer the native plugin
`pytest-flakemetry` records more than the JUnit round-trip can carry: parameter values travel as
structured params instead of being baked into the test name, and retries are recognised, so a test
that passes on rerun is reported as **flaky**. See [Reporters](/guide/reporters#pytest).
:::
