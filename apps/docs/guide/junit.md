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

# Node's own runner
node --test --test-reporter=junit --test-reporter-destination=junit.xml; npx @flakemetry/cli junit junit.xml
```

## How cases are mapped

Each `<testcase>` becomes a test execution, at any depth of nested `<testsuite>` elements:

- **suite** comes from `classname`. A case without one takes the name of its `<testsuite>`, and
  inside nested suites the names from the outermost in: `Cart > When empty`.
- **file path** comes from the `file` attribute, or is derived from a dotted `classname`
  when `file` is absent. It is stored [relative to the folder of the tests](#paths-in-a-report).
- **status** is `fail` for `<failure>` or `<error>`, `skip` for `<skipped>`, otherwise
  `pass`.
- **duration** is `time` (seconds) converted to milliseconds.
- **error** carries the failure message, type, and text as the stack. PHPUnit writes no message and
  starts the text with the name of the test. That line is left out, and the message is the assertion
  under it.
- **start of the run** is the first `timestamp` that can be read and can be real. Some tools write
  the year 1 or 1970 when they do not know the time, and such a date is passed over.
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
| no `timestamp` that can be read, or none from the year 2000 to one day from now | the time of the upload |
| suites that start more than 24 days apart | a run as long as its tests took together |

Named, decimal and hexadecimal character references are decoded, so `it&#39;s` is stored as `it's`.

### Paths in a report

A test is known by its file path, suite and name. PHPUnit and `node --test` write the whole path,
such as `/home/runner/work/app/app/tests/CartTest.php`, which is another path on another machine. So
the CLI takes the folder it runs in off every path, and stores `tests/CartTest.php`.

Run it in the folder the tests ran in. When you cannot, name that folder with `--root-dir`. It does not
have to exist on this machine, so it also works for tests that ran in a container, for reports from
another machine and for Windows paths:

```bash
npx @flakemetry/cli junit junit.xml --root-dir /app
npx @flakemetry/cli import ./ci-artifacts --root-dir /home/runner/work/app/app
```

A path outside that folder is stored as it is.

### Suites of `node --test`

Newer versions of Node, such as 24.24, write the names of the suites into every case, joined with dots:
`Cart.when empty`. Older versions, such as 22.22, write `classname="test"` and no file. Then the names
come from the `<testsuite>` elements and are joined the same way, so a test has the same suite with
both. Without a file in the report, two files with the same suite and test name share one test.

### Tests stored by an older version

Version 1.2 of the CLI and older stored the whole path, and `test` as the suite of every test of an
older Node.

- A test stored with the whole path **keeps its history**. Its next run is recognised as the same test
  in a new place. There are two exceptions, where the old test cannot be told for sure: a test that was
  stored from several folders, and one with the same suite and name as a test in another file of the
  same file name. They start a new history. You can merge it with the old one on the page of the test.
- A test of an older Node that is inside a suite **starts a new history**, because the old one may be of
  several tests. A test outside any suite keeps its own.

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
        xml: ($xml | split($ENV.PWD + "/") | join(""))
      }')"
```

The API cannot know which folder the tests ran in, so it stores the paths as you send them. The last
line of the request takes the current folder off them. Put the folder of the tests in place of
`$ENV.PWD` when they ran somewhere else, such as `"/app/"` in a container. Without it, a test of
PHPUnit or `node --test` is another test on every machine with another folder.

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
