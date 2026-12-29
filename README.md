<div align="center">

<img src="apps/docs/public/logo.svg" width="72" height="72" alt="" />

# Flakemetry

**Treat every test run as a trace, not a report.**

Flakemetry records every test execution as an OpenTelemetry span, keeps its history across runs, branches and refactors, and tells you which tests have stopped being trustworthy, why, and whether they are getting worse.

[![ci](https://github.com/AKogut/flakemetry/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AKogut/flakemetry/actions/workflows/ci.yml?query=branch%3Amain)
[![Coverage](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/AKogut/flakemetry/badges/coverage.json)](https://github.com/AKogut/flakemetry/actions/workflows/ci.yml?query=branch%3Amain)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/AKogut/flakemetry/badge)](https://scorecard.dev/viewer/?uri=github.com/AKogut/flakemetry)
[![npm](https://img.shields.io/npm/v/@flakemetry/playwright-reporter?label=%40flakemetry%2Fplaywright-reporter&color=0969da)](https://www.npmjs.com/package/@flakemetry/playwright-reporter)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-0969da.svg)](LICENSE)
[![Live demo](https://img.shields.io/badge/live%20demo-real%20CI%20history-1a7f5a.svg)](https://akogut.github.io/flakemetry/demo/)
[![Docs](https://img.shields.io/badge/docs-akogut.github.io-0969da.svg)](https://akogut.github.io/flakemetry/)

</div>

[![Flakemetry on the real history of public test suites](docs/demo.gif)](https://akogut.github.io/flakemetry/demo/)

<div align="center"><sub>Recorded from the live demo on 29 November 2026 · <a href="https://akogut.github.io/flakemetry/demo/"><b>open it as it is today</b></a> · <a href="https://akogut.github.io/flakemetry/flakemetry-demo.mp4">one-minute walkthrough</a> · <a href="examples/public-demo/README.md">how the demo is built</a></sub></div>

## What it found on real suites

The [live demo](https://akogut.github.io/flakemetry/demo/) runs on the real CI history of four public suites, Flakemetry's own among them. It is rebuilt from nothing every night through the same API, worker and scoring as any instance, and nothing in it is seeded. On the build of 29 November 2026:

- **The runner that looked most reliable was hiding the most.** The mobile suite runs one catalogue of test cases through Appium on Android and iOS, XCUITest and Espresso. XCUITest went red on 4 of 93 runs, the best record of the four, yet on 23 of the runs it reported green a test had failed and only a retry saved it. [Compare the four runners](https://akogut.github.io/flakemetry/demo/#one-app-four-runners).
- **A run that never started is not a flake.** From late October the hosted platform behind the API suite answered 500 on every per-id route, and the suite's readiness gate stopped each run before any test started. Those 14 runs on 10 nights show as "no tests ran", and no test is marked down for them.
- **Nor is a partial outage.** On 31 August that platform failed 22 of the 128 tests that ran. 19 failed with one error and passed on the same commit on other nights, so their failures are set aside with a reason the reader can see. The other 3 failed in their own way and still count. [The API suite's board](https://akogut.github.io/flakemetry/demo/restful-booker/flaky.html).

## What it does

| Capability | What you get |
| --- | --- |
| **History per test, not per report** | Runs arrive as OTLP. A test keeps its identity through file moves and renames, and each browser, platform or set of parameters is scored on its own. |
| **Explainable flaky scoring** | A Beta-Binomial score with time decay and reason codes. A mass failure or a shared outage is set aside instead of counted against every test. |
| **AI root-cause analysis** | Failures are clustered by signature first, and only a signature without an analysis reaches a model, Claude, a local Ollama or any OpenAI-compatible server, within a budget. |
| **Which change, and what it costs** | The commit a test stopped being reliable at, and the CI minutes and engineer hours a flaky test spends. |
| **Acts on what it finds** | Auto-quarantine, tracker issues filed and closed as tests recover, health badges, Slack, Discord, Microsoft Teams, email and signed webhooks. |
| **CI-native** | A GitHub Action, a sticky PR comment and a gate that blocks only new failures. Ingestion answers `202` and never blocks CI. |
| **Any runner** | Reporters for Playwright, Vitest, Jest, WebdriverIO and pytest. Allure results, XCUITest summaries and JUnit XML through the CLI. |
| **Open and yours** | REST API with OpenAPI, a CLI, plugins, full export and verified deletion. Self-hosted with `docker compose up` or Helm, MIT. |

## Engineering highlights

- **A suite of a few thousand tests could not be ingested at all.** Prisma caps an interactive transaction at 5 s and the worker wrote one statement per test, so a run past roughly 1,000 tests was accepted with a `202`, failed all five attempts and landed in the dead letter queue. Writes are batched now and the contract maximum of 5,000 executions persists. [#234](https://github.com/AKogut/flakemetry/pull/234)
- **The performance gate counts queries, not seconds.** Its first run found 2,173 queries for 1,000 executions, two per test. The rollups now take the same few queries for 5,000 executions as for 1,000. A wall-clock threshold on a shared runner would be a flaky test of its own. [#278](https://github.com/AKogut/flakemetry/pull/278)
- **A CI matrix lost most of its data and said "uploaded".** Every job of a matrix shared one idempotency key, so replaying a real Playwright history stored 54 of 254 batches. Now 254 of 254 are stored, and a second delivery adds nothing. [#409](https://github.com/AKogut/flakemetry/pull/409)
- **Tenant isolation is proved, not asserted.** Two structurally identical tenants run through the list queries, the lookups with a foreign id and the writes, and a guard fails when a new project-scoped query is not covered. Row-level security is not enabled, and the threat model says so. [#277](https://github.com/AKogut/flakemetry/pull/277)
- **Webhooks are signed and resist SSRF.** Every address a hostname resolves to must be public before the request, redirects are never followed, an 8-second timeout bounds a hung receiver, and the HMAC-SHA256 covers a timestamp against replay. DNS rebinding is documented as not fully closed. [#247](https://github.com/AKogut/flakemetry/pull/247)
- **Green CI that tested nothing, found twice.** Turbo's strict env mode hid `DATABASE_URL`, so 31 database tests skipped in silence until `REQUIRE_DB=1` made a missing database fail the run, and CI went from 91 tests executing to 122 [#111](https://github.com/AKogut/flakemetry/pull/111). The Vitest reporter delivered nothing on Vitest 4 while its unit tests passed [#229](https://github.com/AKogut/flakemetry/pull/229), so every reporter now runs against a live stack in CI [#237](https://github.com/AKogut/flakemetry/pull/237).
- **The dashboard's first browser tests found what unit tests could not.** A Playwright suite with axe on every page found a seed that had aged out of every window, five unlabelled selects, 3.2:1 button contrast, a "shown once" token that came back on every reload, and a Content-Security-Policy that made WebKit, Safari's engine, load nothing on localhost. It now runs in Chromium and WebKit on every dashboard change. [#514](https://github.com/AKogut/flakemetry/pull/514) · [#520](https://github.com/AKogut/flakemetry/pull/520) · [#524](https://github.com/AKogut/flakemetry/pull/524)
- **The Helm chart never installed on a fresh cluster.** Its migration hook needed a ServiceAccount and a Secret that Helm had not created yet, and CI only linted and templated the chart. CI now installs and upgrades it on a kind cluster. [#352](https://github.com/AKogut/flakemetry/pull/352)

The reasoning behind these decisions is on the [engineering page](https://akogut.github.io/flakemetry/engineering/).

## Architecture

```mermaid
---
config:
  flowchart:
    wrappingWidth: 480
---
flowchart TD
  R["Reporter · OTLP · GitHub Action"] -- "OTLP over HTTP or gRPC, idempotency key" --> API["Ingestion API (Fastify)<br/>validate + enqueue"]
  API -. "202, never blocks CI" .-> R
  API -- "durable queue (Postgres SKIP LOCKED)" --> W["Workers<br/>normalize → test identity → flaky scoring<br/>→ signature clustering → AI RCA"]
  W --> PG[("PostgreSQL<br/>relational + JSONB")] & OS[("Object store<br/>S3 compatible")]
  PG & OS --> UI["Next.js dashboard<br/>runs · test history · flaky board · RCA"] & Q["REST API<br/>CLI · badges · export"]
```

The write path answers `202` at once and does the heavy work in the workers, so ingestion never blocks CI. The [architecture page](https://akogut.github.io/flakemetry/concepts/architecture) has the detail.

## Quickstart

Sign-in uses GitHub OAuth, so first create an OAuth app with the callback `http://localhost:3000/api/auth/callback/github`. Its ID and secret go in `.env` as `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`.

```bash
git clone https://github.com/AKogut/flakemetry.git
cd flakemetry
cp .env.example .env
echo "AUTH_SECRET=$(openssl rand -base64 32)" >> .env
docker compose up
```

The dashboard is on [localhost:3000](http://localhost:3000) and the ingestion API on [localhost:4000](http://localhost:4000), seeded with demo runs, and the first account to sign in adopts the seeded workspace. [Self-hosting](https://akogut.github.io/flakemetry/guide/self-hosting) covers configuration and production, and [Integrating a project](https://akogut.github.io/flakemetry/guide/integrate) walks a real project to its first insight. Then send it your runs:

- **Playwright**: [`@flakemetry/playwright-reporter`](https://akogut.github.io/flakemetry/guide/reporters#playwright)
- **Vitest**: [`@flakemetry/vitest-reporter`](https://akogut.github.io/flakemetry/guide/reporters#vitest)
- **Jest**: [`@flakemetry/jest-reporter`](https://akogut.github.io/flakemetry/guide/reporters#jest)
- **WebdriverIO**: [`@flakemetry/wdio-reporter`](https://akogut.github.io/flakemetry/guide/reporters#webdriverio), for WebdriverIO 9 and 10
- **pytest**: [`pytest-flakemetry`](https://akogut.github.io/flakemetry/guide/reporters#pytest), installed from this repository until it is on PyPI
- **No server yet**: [`@flakemetry/html-reporter`](https://akogut.github.io/flakemetry/guide/html-report) writes an interactive report of one run that opens in a browser
- **Anything else**: Allure, XCUITest and JUnit XML through [`@flakemetry/cli`](https://akogut.github.io/flakemetry/guide/junit)

In GitHub Actions, the reporter writes a results file, and the upload sends it with the screenshots, videos and traces whatever the tests did. The [GitHub Action guide](https://akogut.github.io/flakemetry/guide/github-action) adds the PR comment and the gate.

```yaml
- name: Run tests
  run: npx playwright test
  env:
    FLAKEMETRY_OUTPUT_FILE: flakemetry-results.json

- name: Upload to Flakemetry
  if: always()
  uses: AKogut/flakemetry/.github/actions/flakemetry@v1
  with:
    token: ${{ secrets.FLAKEMETRY_TOKEN }}
    endpoint: ${{ secrets.FLAKEMETRY_ENDPOINT }}
```

`@v1` moves with each release. To choose when the action changes, [pin a release tag or a commit sha](https://akogut.github.io/flakemetry/guide/github-action#pin-a-version).

## How it works

- [Test identity](https://akogut.github.io/flakemetry/concepts/test-identity): a multi-level fingerprint, exact, moved and renamed, that stitches history across refactors.
- [Flaky scoring](https://akogut.github.io/flakemetry/concepts/flaky-scoring): the model, its strongest signal of same commit and different result, and every reason code.
- [AI root-cause analysis](https://akogut.github.io/flakemetry/concepts/ai-rca): cluster first, ask a model second, budget-gated and cached per signature.
- [OpenTelemetry conventions](https://akogut.github.io/flakemetry/concepts/otel-conventions): the spans and attributes every reporter emits.

## Monorepo layout

```
apps/
  api/                Fastify ingestion, tRPC query and public REST API
  web/                Next.js dashboard
  web-e2e/            browser tests of the dashboard, Playwright and axe
  worker/             identity, scoring, clustering, RCA, retention, erasure
  docs/               VitePress documentation site
packages/
  contracts/          zod schemas and shared types
  core/               pure domain logic: identity and flaky scoring
  db/                 Prisma schema and migrations
  queries/            tenant-scoped read queries shared by the api and the dashboard
  ai/                 LLM provider abstraction and root-cause analysis
  notify/             Slack, Discord, Teams, email, signed webhooks and tracker issues
  storage/            object storage for artifacts
  plugin-host/        loads plugins and runs their hooks under a deadline
  sdk/                OpenTelemetry instrumentation and ingest client
  reporter/  vitest-reporter/  jest-reporter/  wdio-reporter/   Playwright, Vitest, Jest and WebdriverIO reporters
  html-reporter/      interactive HTML report of a run
  pytest-flakemetry/  pytest plugin (Python)
  cli/                @flakemetry/cli
  build-config/  eslint-config/  tsconfig/   shared tooling
deploy/               compose, Helm chart, Terraform, backups, observability, runbook
examples/             public demo, sample suite, reporter smoke tests, plugin examples
```

## Project status

The planned milestones are built, and the project is maintained. That means bug fixes, security and dependency updates, and support for new versions of the test runners. New features start as a [discussion](https://github.com/AKogut/flakemetry/discussions/categories/ideas). [SUPPORT.md](SUPPORT.md) says where to ask and what is covered, and [Versions and compatibility](https://akogut.github.io/flakemetry/reference/versioning) says what a version number promises.

Flakemetry stays self-hosted and MIT: there is no paid edition and no hosted service, and [none is planned](https://github.com/AKogut/flakemetry/issues/51). Still open are [the public launch](https://github.com/AKogut/flakemetry/issues/77) and [the pytest plugin on PyPI](https://github.com/AKogut/flakemetry/issues/245). The rest is on the [board](https://github.com/users/AKogut/projects/14) and in the [issues](https://github.com/AKogut/flakemetry/issues).

## Documentation

The [documentation site](https://akogut.github.io/flakemetry/) is the guide: setup, reporters, CI, the concepts above, configuration, data governance and the [threat model](https://akogut.github.io/flakemetry/reference/threat-model). It is built from [`apps/docs`](apps/docs) on every change.

## Contributing

A pnpm and Turborepo monorepo, short-lived branches and squash-merged PRs. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules, and issues labelled [`good first issue`](https://github.com/AKogut/flakemetry/labels/good%20first%20issue) are scoped to one package.

## Licence

[MIT](LICENSE) © Andrii Kohut
