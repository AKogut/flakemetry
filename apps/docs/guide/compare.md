# How Flakemetry compares

Several tools already keep test results and flag flaky tests. This page describes each one the way
its own documentation does, next to what Flakemetry does, so a team can choose the one that fits.
Every statement about another product links to the page it comes from.

Checked in December 2026. These products change often, so follow the links before relying on a
detail here. Where a cell says _not documented_, the product's documentation, read that month, does
not describe the feature. It may still exist, and the vendor can say.

## At a glance

Each row is sourced in its section below.

| Tool | Runs where | Licence | OpenTelemetry in |
| --- | --- | --- | --- |
| [Flakemetry](#flakemetry) | Self-hosted | MIT | Yes, OTLP/HTTP with JSON or protobuf, and OTLP/gRPC |
| [Allure Report](#allure-report) | A static report you host | Apache-2.0 | Not documented |
| [Allure TestOps](#allure-testops) | Vendor cloud or self-hosted | Commercial | Not documented |
| [ReportPortal](#reportportal) | Self-hosted or SaaS | Apache-2.0, some paid features | Not documented |
| [Datadog Test Optimization](#datadog-test-optimization) | Hosted by Datadog | Commercial | Not documented for test results |
| [Trunk Flaky Tests](#trunk-flaky-tests) | Hosted, on-premises in private preview | Commercial | Not documented |
| [BuildPulse](#buildpulse) | Hosted | Commercial | Not documented |
| [Currents](#currents) | Hosted, self-hosted on Enterprise | Commercial | Not documented |
| [Buildkite Test Engine](#buildkite-test-engine) | Hosted | Commercial | Yes, OTLP/HTTP with protobuf |

| Tool | Flaky signal | Quarantine |
| --- | --- | --- |
| [Flakemetry](#flakemetry) | A score from six signals, with reasons | Read by the PR gate, the test still runs |
| [Allure Report](#allure-report) | Status flipping across recent results | Not documented |
| [Allure TestOps](#allure-testops) | 3 or more status changes in the last 10 executions | Mutes |
| [ReportPortal](#reportportal) | Passed and failed switches, in a dashboard widget | Not documented |
| [Datadog Test Optimization](#datadog-test-optimization) | Passed and failed on one commit | The test runs, its failure does not fail CI |
| [Trunk Flaky Tests](#trunk-flaky-tests) | Monitors: pass on retry, failure rate, failure count | The CLI overrides the exit code |
| [BuildPulse](#buildpulse) | Passed and failed on the same code, or a failure rate | A list the pipeline applies |
| [Currents](#currents) | Did not pass on the first attempt | The test runs, a failure is reported as skipped |
| [Buildkite Test Engine](#buildkite-test-engine) | Monitors: passed on retry, transition count | Mute or skip, applied by its client |

## Flakemetry

Flakemetry records every test execution as an OpenTelemetry span: a `test.run` root span for each
CI job and a `test.case` span for each execution, with retries as separate cases
([OTel test conventions](/concepts/otel-conventions)). History belongs to a test identity that
survives file moves and renames, not to a report
([Test identity](/concepts/test-identity)).

- **Ways in.** Native reporters cover Playwright, Vitest, Jest, WebdriverIO and pytest, and the
  [reporters page](/guide/reporters) has the current list. Any runner that writes JUnit XML can
  upload it, and Allure results and the XCUITest JSON summary have uploads of their own
  ([Any runner via JUnit XML](/guide/junit)). Anything that sends OTLP/HTTP, with JSON or protobuf
  bodies, can post to `/v1/traces`, and anything that sends OTLP/gRPC can export to the API's gRPC
  port ([OTel test conventions](/concepts/otel-conventions)).
- **Flaky detection.** A score blended from six signals over a test's latest 500 executions, the
  heaviest being the same commit giving a different result, with reason codes alongside. Failures
  from a run where at least half the suite failed together are set aside, and so are failures that
  many tests shared with one error when each test passed on the same commit in another run
  ([Flaky scoring](/concepts/flaky-scoring)).
- **Quarantine.** A test above the bar, 0.8 by default, is quarantined automatically when the
  project's policy allows it ([Configuration](/reference/configuration)), and a person can
  quarantine or release one by hand ([CLI](/guide/cli#flakemetry-quarantine)). With the
  default strictness the PR gate counts a quarantined test as a known flake and does not block on
  it ([GitHub Action](/guide/github-action#the-quality-gate)). The test still runs, and Flakemetry
  never changes the test command's exit code ([`flakemetry run`](/guide/cli#flakemetry-run-command)).
- **CI.** Uploads work from any CI, and GitLab CI, CircleCI and Jenkins are detected without
  configuration ([Integrating a project](/guide/integrate#_7-wire-it-into-ci)), except by the pytest plugin,
  which detects GitHub Actions only ([pytest](/guide/reporters#pytest)). The sticky PR
  comment ships as a GitHub Action. The quality gate ships as a GitHub Action and, for any other
  CI, as [`flakemetry gate`](/guide/cli#flakemetry-gate).
- **Beyond detection.** Root-cause analysis of each failure signature by Claude, a local Ollama
  model or any OpenAI-compatible server, within a daily token budget
  ([AI root-cause](/concepts/ai-rca)). The commit a test stopped being reliable at
  ([bisect](/guide/bisect)), the CI time retries cost ([cost](/guide/cost)), and tracker issues on
  GitHub or GitLab that close themselves when the test recovers ([tracker issues](/guide/tracker)).
- **Running it.** MIT licensed. `docker compose up` on one host, or a Helm chart and an AWS
  Terraform module for more ([Self-hosting](/guide/self-hosting)). There is no hosted service.

Flakemetry does not retry tests, skip them, split a suite across machines or pick tests by what
changed. The runners and several of the tools below do.

## Allure Report

[Allure Report](https://allurereport.org/docs/) is an "open-source framework-agnostic test result
visualization tool". An integration hooks into the test framework and writes result files to a
directory, `allure-results` by default, and the `allure` command builds an HTML report from them
that can be archived or hosted on any web server
([How it works](https://allurereport.org/docs/how-it-works/)). There is no server to run.

History between reports depends on the version. Allure 3 reads and appends to a JSONL file named
by `historyPath`. Allure 2 needs the `history` directory of the last report copied into the results
before the next one is generated, and keeps up to 20 reports. Retries within one launch are shown
as retries and are not part of the history
([History and retries](https://allurereport.org/docs/history-and-retries/)).

Allure marks results as flaky, retried, newly failed, newly passed or newly broken. Allure 3 flags a
test as flaky when its status has been changing back and forth: by default it looks at tests that
failed or broke in the latest launch and at up to 10 earlier results from the same environment,
and the rule is configurable. Allure 2 flags a test that failed within the latest 5 launches,
passed later, and failed or broke in the latest one. Allure 3 can also rerun failed tests itself
with `allure run --rerun` ([Test stability](https://allurereport.org/docs/test-stability/)).

Both [Allure 2](https://github.com/allure-framework/allure2) and
[Allure 3](https://github.com/allure-framework/allure3) are Apache-2.0. Integrations cover
JavaScript, Python, Java, C#, PHP and Ruby, among them Playwright, Jest, Vitest, Cypress,
WebdriverIO, pytest, JUnit, TestNG, NUnit, xUnit.net, RSpec, Go, Kotlin, Rust and Flutter
([Allure docs](https://allurereport.org/docs/)).

Allure supports far more frameworks than Flakemetry, and a report needs nothing running behind it.
The two also work together: `flakemetry allure` uploads the same results directory and keeps every
attempt of a retried test ([Allure results](/guide/junit#allure-results)), so a team can keep its
Allure report and add history across runs.

## Allure TestOps

[Allure TestOps](https://docs.qameta.io/) is Qameta's reporting platform and test management system
built on the Allure format. It comes as Cloud, which Qameta operates, or Self-Hosted, which the team
installs and runs
([deployment options](https://docs.qameta.io/getting-started/choose-default-or-self-hosted-deployment/)),
and both are paid plans ([Qameta pricing](https://qameta.io/pricing)). A launch is "the shared
execution context for one testing activity", and a test result is "one execution attempt of a test
inside a launch" ([terms and concepts](https://docs.qameta.io/getting-started/terms-and-concepts/)).

From release 26.2.1.2 a test is marked flaky "when at least 3 status transitions occur within its
10 most recent executions". The environment is taken into account and retries are counted
([flaky test detection](https://docs.qameta.io/use-testops/execution-and-reporting/unstable-tests-detection/)).
Mutes suppress expected noise from a result or a test case, and defects record known problems, with
automation rules that match future failures
([terms and concepts](https://docs.qameta.io/getting-started/terms-and-concepts/)).

TestOps manages test cases as well as results, which Flakemetry does not, and Qameta can run it.

## ReportPortal

[ReportPortal](https://reportportal.io/docs/) is a test results service under the Apache 2.0
licence, free to use and modify, with Quality Gates and SCIM as paid features. It is self-hosted
with Docker or Kubernetes
([installation](https://reportportal.io/docs/installation-and-deployment/)) or bought as
[SaaS](https://reportportal.io/pricing/saas/). A deployment runs several services, among them the
API, the UI, an analyzer, RabbitMQ and MinIO
([repository](https://github.com/reportportal/reportportal)).

A launch holds test items arranged the way the automation is: suite, test, step, log
([launches](https://reportportal.io/docs/working-with-test-results/ViewLaunches/)). History follows
a test case hash built from the Test Case ID when one is set, and from the test's full path
otherwise. By default it spans launches with the same name
([history](https://reportportal.io/docs/working-with-test-results/HistoryOfLaunches/)).

Flaky tests appear in the "Flaky test cases table (TOP-50)" widget: tests whose status changed at
least once between passed and failed within the selected launches, 2 to 100 of them and 30 by
default. Only the last retry in each launch counts
([flaky test cases widget](https://reportportal.io/docs/dashboards-and-visualization/FlakyTestCasesTableTop50/)).

Its strength is triage. Auto-Analysis uses machine learning on results the team has already
investigated to categorise new failures, with OpenSearch and an analyzer service behind it
([Auto-Analysis](https://reportportal.io/docs/analysis/AutoAnalysisOfLaunches/)). Flakemetry groups
failures by a lexical signature, lets a person mark a group as a known issue, and sends only new
signatures to a language model ([AI root-cause](/concepts/ai-rca)). It does not train on the team's
past classifications.

Agents cover Java, JavaScript (Playwright, Jest, Vitest, WebdriverIO, Cypress, Mocha and others),
.NET, Python (pytest, Robot Framework, behave, nosetests), PHP, XCTest and Gauge
([test frameworks](https://reportportal.io/docs/integrations/test-frameworks/)). JUnit XML and Robot
Framework output can be imported ([import](https://reportportal.io/docs/integrations/import/)).

## Datadog Test Optimization

[Test Optimization](https://docs.datadoghq.com/tests/) is part of Datadog's CI/CD Optimization,
which "combines CI Visibility and Test Optimization into one unified interface". It shows each test
session with its modules, suites and tests, and when a test calls services instrumented with
Datadog, the full distributed trace (same page). Datadog runs it on its own regional
[sites](https://docs.datadoghq.com/getting_started/site/), as a paid product
([Datadog pricing](https://www.datadoghq.com/pricing/)). Its JavaScript tracer,
[`dd-trace-js`](https://github.com/DataDog/dd-trace-js), is open source under Apache-2.0 and
BSD-3-Clause.

Results come from Datadog's libraries for .NET, Go, Java, JavaScript, Python, Ruby and Swift, or
from a JUnit XML upload ([setup](https://docs.datadoghq.com/tests/setup/)). In JavaScript that
covers Jest, Mocha, Cucumber, Cypress, Playwright, Vitest and WebdriverIO
([JavaScript setup](https://docs.datadoghq.com/tests/setup/javascript/)). The setup pages do not
describe sending test results as OpenTelemetry.

A flaky test is one that "exhibits both a passing and failing status across multiple test runs for
the same commit" ([flaky tests](https://docs.datadoghq.com/tests/flaky_tests/)). Flaky Management
tracks each one as Active, Quarantined, Disabled or Fixed. A quarantined test keeps running, and
its failures do not affect CI status; a disabled one is skipped. Quarantining needs Datadog's own
instrumentation, and each flaky test is given a root-cause category by AI
([Flaky Management](https://docs.datadoghq.com/tests/flaky_management/)).

Datadog also changes how tests run, which Flakemetry does not. Early Flake Detection retries tests
it has not seen before up to ten times
([Early Flake Detection](https://docs.datadoghq.com/tests/flaky_tests/early_flake_detection/)).
Auto Test Retries retries a failing test up to five times by default
([Auto Test Retries](https://docs.datadoghq.com/tests/flaky_tests/auto_test_retries/)). Test Impact
Analysis selects and runs only the tests relevant to the code a commit changes
([Test Impact Analysis](https://docs.datadoghq.com/tests/test_impact_analysis/)).

## Trunk Flaky Tests

[Trunk Flaky Tests](https://docs.trunk.io/flaky-tests/overview) finds, tracks and quarantines flaky
tests, and tells them apart from broken tests, which fail consistently. Results go up through the
`trunk` CLI as JUnit XML, Bazel Build Event Protocol JSON, XCResult bundles or Swift xunit XML
([CLI reference](https://docs.trunk.io/flaky-tests/reference/cli-reference)). Its guides cover
frameworks from Jest, Playwright, Vitest and pytest to Go, RSpec, XCTest and Bazel
([frameworks](https://docs.trunk.io/flaky-tests/get-started/frameworks)), and CI providers including
GitHub Actions, GitLab, Jenkins, CircleCI and Azure DevOps
([CI providers](https://docs.trunk.io/flaky-tests/get-started/ci-providers)). It is a hosted, paid
service ([Trunk pricing](https://trunk.io/pricing)), with on-premises in private preview
([product page](https://trunk.io/flaky-tests)).

Detection is a set of monitors ([detection](https://docs.trunk.io/flaky-tests/detection)).
Pass-on-retry flags a test that fails and passes on the same commit, on any branch. Failure-rate and
failure-count monitors flag tests over thresholds the team sets, and a failure-rate monitor can be
scoped to a set of branches. Uploads in which
most tests fail, more than 80% by default, are treated as infrastructure failures and left out
([Infrastructure Failure Protection](https://docs.trunk.io/flaky-tests/detection/infrastructure-failure-protection)).

Quarantine changes the job's result. The CLI asks Trunk which of the failed tests are quarantined
and overrides the exit code for those, so a job whose failures are all quarantined passes.
Quarantined tests keep running and reporting
([quarantining](https://docs.trunk.io/flaky-tests/quarantining)). Trunk also opens tickets in Jira,
Linear and Asana ([ticketing](https://docs.trunk.io/flaky-tests/management/ticketing)).

## BuildPulse

[BuildPulse](https://buildpulse.io/) sells CI runners for GitHub Actions, CircleCI and Semaphore
alongside Flaky Tests, code coverage and engineering metrics. Flaky Tests reads JUnit XML, uploaded
from CI with the BuildPulse GitHub Action or its upload API
([overview](https://docs.buildpulse.io/flaky-tests/overview),
[exporting results](https://docs.buildpulse.io/Getting%20Started/Export%20Test%20Results)). Guides
cover Cypress, Go, Jest, Minitest, Mocha, PHPUnit, pytest and RSpec, on Bitbucket Pipelines, GitHub
Actions, CircleCI, Travis CI, Semaphore and other providers
([BuildPulse docs](https://docs.buildpulse.io/)). It is hosted and paid
([BuildPulse pricing](https://buildpulse.io/pricing)).

A flaky test is "a test that exhibits both a passing and a failing result with the same code",
judged by the git tree SHA ([overview](https://docs.buildpulse.io/flaky-tests/overview)). A test is
also flagged when its failure rate over the last 30 days reaches a threshold, 3% by default, with
at least 10 runs and failures on at least two branches
([flaky tests dashboard](https://docs.buildpulse.io/flaky-tests/guides/Flaky%20Tests%20Dashboard)).

Quarantine is a list the pipeline reads from the API. The pipeline can fail the job only on
failures outside the list, or skip listed tests before they run. Quarantine "does not change your
CI result on its own"
([quarantining](https://docs.buildpulse.io/flaky-tests/guides/Test%20Quarantining)).

## Currents

[Currents](https://currents.dev/) describes itself as "a Playwright reporter, dashboard and test
orchestrator for teams running Playwright tests in CI", and also takes Jest, Vitest, Cypress, the
Node.js test runner and any framework that writes JUnit XML (same page). Its documentation calls it
"a cloud platform, dashboard and test orchestrator"
([Currents docs](https://docs.currents.dev/)). It is paid, and self-hosting
is an Enterprise feature ([Currents pricing](https://currents.dev/pricing)).

"A flaky test is a test that did not succeed on the first attempt", so detection needs retries
turned on ([flaky tests](https://docs.currents.dev/dashboard/tests/flaky-tests)).

Quarantine is a rule set in the dashboard. A quarantined test still runs, a failing attempt is
reported as skipped, and the failure does not fail the run. It works through the
`@currents/playwright` fixtures, and for Jest, Node.js test runner, JUnit XML and Cypress results
uploaded with `currents run upload`
([quarantine](https://docs.currents.dev/guides/quarantine-flaky-tests)).

Its orchestrator keeps a live queue of pending tests and hands them to CI machines as they become
free, using past durations to improve the split
([orchestration](https://docs.currents.dev/guides/test-orchestration)).

## Buildkite Test Engine

[Test Engine](https://buildkite.com/docs/pipelines/configure/tests) is "the testing layer of
Buildkite Pipelines" and also accepts results from other CI systems. It has collectors for Ruby,
JavaScript (Jest, Mocha, Cypress, Jasmine, Playwright, Vitest), Python (pytest), Go, Swift,
Android, .NET, Elixir and Rust. Execution data is stored in S3 and deleted after 120 days (same
page). JUnit XML and JSON can be imported, and custom collectors written
([other collectors](https://buildkite.com/docs/pipelines/configure/tests/test-collection/other-collectors)).
It is a paid product
([Buildkite pricing](https://buildkite.com/pricing/)).

It ingests OpenTelemetry. Test results arrive as traces over OTLP/HTTP with protobuf, not JSON or
gRPC, and each execution needs a root test span
([OpenTelemetry collection](https://buildkite.com/docs/pipelines/configure/tests/test-collection/opentelemetry)).
Flakemetry takes OTLP/HTTP with JSON or protobuf, and OTLP/gRPC, so the two share a protocol,
though each expects the span attributes of its own conventions.

Its monitors flag a test that "both passes and fails on the same git commit SHA" and count
transitions between passing and failing over a window
([monitors](https://buildkite.com/docs/pipelines/configure/tests/workflows/monitors)). A muted test
keeps running but its failures do not affect the build, and a skipped test does not run. Its
client, bktec, applies the state while the tests run
([test state](https://buildkite.com/docs/pipelines/configure/tests/test-suites/test-state-and-quarantine)).
Test Engine also splits tests across parallel jobs
([Test Engine](https://buildkite.com/docs/pipelines/configure/tests)).

## Built into CI and the runners

- **GitHub Actions** can re-run a workflow run, its failed jobs or a single job, up to 50 times
  ([re-running workflows and jobs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)).
  It works on jobs, and the page says nothing about individual tests.
- **GitLab** unit test reports show `Failed {n} time(s) in {default_branch} in the last 14 days`
  for a test that failed on the default branch recently, on every tier
  ([unit test reports](https://docs.gitlab.com/ci/testing/unit_test_reports/)).
- **CircleCI** Test Insights labels as flaky the tests "that failed and passed on the same commit
  in a 14-day window" ([Test Insights](https://circleci.com/docs/guides/insights/insights-tests/)).
- **Playwright** retries failing tests when `retries` is set, and reports a test that failed and
  then passed as flaky ([retries](https://playwright.dev/docs/test-retries)). Since 1.52,
  `failOnFlakyTests` makes such a run exit with an error
  ([TestConfig](https://playwright.dev/docs/api/class-testconfig#test-config-fail-on-flaky-tests)).
- **Jest** `jest.retryTimes` and **Vitest** `retry` rerun failing tests
  ([Jest](https://jestjs.io/docs/jest-object#jestretrytimesnumretries-options),
  [Vitest](https://vitest.dev/config/retry)). For **pytest**, the
  [`pytest-rerunfailures`](https://pypi.org/project/pytest-rerunfailures/) plugin does the same.

The runner features judge one run at a time. GitLab and CircleCI look back 14 days. Flakemetry's
reporters record a test that passed on a retry as flaky, so these retries become the pass-on-rerun
evidence in its score ([Flaky scoring](/concepts/flaky-scoring#reason-codes)). The Playwright and
WebdriverIO reporters also keep every attempt as an execution of its own.

## When Flakemetry is the wrong choice

- **You want a hosted service and no infrastructure.** Flakemetry is self-hosted only. Running it
  means a PostgreSQL database, an object store, the API, the worker and the dashboard, with their
  upgrades and backups ([Self-hosting](/guide/self-hosting)). Every other tool compared above
  except Allure Report can be bought as a service its vendor runs.
- **You need a mature vendor.** Flakemetry is a young open-source project. The first commit was in
  July 2026, 1.0 came out in December 2026, and there is no support contract or service-level
  agreement to buy.
- **Your runners have no Flakemetry reporter.** Java, .NET, Go, Ruby and PHP suites come in through
  JUnit XML, which carries retries only from the tools that write them: Surefire, Failsafe, Gradle
  and gotestsum ([Retries](/guide/junit#retries)). For the rest the pass-on-rerun signal is missing
  ([Flaky scoring](/concepts/flaky-scoring#reason-codes)). Allure results keep retries
  ([Allure results](/guide/junit#allure-results)). Allure, ReportPortal, Datadog, Trunk and Buildkite
  document integrations for many more runners.
- **You already pay for Datadog.** If the services are traced in Datadog, Test Optimization puts
  test spans next to those traces, and adds retries, early flake detection and test selection that
  Flakemetry does not have. Flakemetry would be a second system to run beside it.
- **You need quarantine to change the result of the test command itself.** Flakemetry's quarantine
  is read by its PR gate, a separate step that ships as a GitHub Action and as
  [`flakemetry gate`](/guide/cli#flakemetry-gate) for any other CI, and the test command keeps its
  own exit code. Trunk's CLI, Datadog, Currents and Buildkite's bktec apply quarantine to the job
  itself.
- **You need test splitting, orchestration or test selection.** Currents and Buildkite Test Engine
  distribute tests across machines, and Datadog's Test Impact Analysis selects them. Flakemetry does
  none of these.
- **You need test case management, or a detailed report with no server.** Allure TestOps manages
  test cases, and Allure Report builds a static report from result files. Flakemetry can sit next
  to either by reading Allure results.
