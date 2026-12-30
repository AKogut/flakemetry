# Development guide

This page gets you from a fresh clone to a pull request: how to set the repository up, where
things live, how the tests work, and the handful of changes that touch more than one package.
The rules for branches, commits and changesets are in
[CONTRIBUTING.md](https://github.com/AKogut/flakemetry/blob/main/CONTRIBUTING.md).

## Setting up

You need Node 22.18 or later (the build toolchain requires it; the published packages run on Node 22.15 or later), pnpm (the version pinned in `packageManager`; `corepack enable`
provides it), and Docker.

```bash
git clone https://github.com/AKogut/flakemetry.git
cd flakemetry
pnpm install
pnpm build
cp .env.example .env
echo "AUTH_SECRET=$(openssl rand -base64 32)" >> .env
docker compose up -d postgres
```

Compose reads the whole file also for one service, so it asks for `AUTH_SECRET` here already.

That is enough for every package's tests. To run the whole product (API, worker, dashboard,
object store) the way a user does, seeded with the demo dataset:

```bash
pnpm stack:up
```

The dashboard signs in through GitHub, and through an OpenID Connect provider when one is set
up ([Single sign-on](/guide/team#single-sign-on)). The [self-hosting guide](/guide/self-hosting)
explains the OAuth app GitHub sign-in needs.

## Where things live

Dependencies point one way: apps depend on packages, packages depend on `contracts`, and
nothing depends on an app. The published packages are the ones a user installs. Everything
else ships inside the Docker images.

| Workspace | What it is | Published |
| --- | --- | --- |
| `apps/api` | Fastify service: ingestion (`/v1/ingest`, OTLP `/v1/traces`), the REST read API, badges, tRPC | no |
| `apps/worker` | Queue consumer: identity, scoring, rollups, clustering, AI analysis, notifications, retention | no |
| `apps/web` | Next.js dashboard | no |
| `apps/web-e2e` | Browser tests for the dashboard: Playwright and axe, against a production build | no |
| `apps/docs` | This documentation site (VitePress) | no |
| `packages/contracts` | zod schemas shared by everything: ingestion payloads, config, policy, REST surface | yes |
| `packages/core` | Pure domain logic: test identity, fingerprints, flaky scoring, scrubbing. No I/O | yes |
| `packages/sdk` | Recording, OTLP export, delivery, CI detection | yes |
| `packages/reporter` | `@flakemetry/playwright-reporter` | yes |
| `packages/vitest-reporter` | `@flakemetry/vitest-reporter` | yes |
| `packages/jest-reporter` | `@flakemetry/jest-reporter` | yes |
| `packages/wdio-reporter` | `@flakemetry/wdio-reporter` | yes |
| `packages/html-reporter` | `@flakemetry/html-reporter`: the HTML report. Its page is built into it, and so are the Playwright, Vitest and Jest reporters: a changeset for one of them needs a line for this package too | yes |
| `packages/cli` | `flakemetry` command: upload, run, junit, allure, xcresult, import, flaky, quarantine, gate, report, discord, doctor, config | yes |
| `packages/pytest-flakemetry` | pytest plugin (Python, installed from this repository until it is on PyPI) | no |
| `packages/db` | Prisma schema, migrations, seed, client | no |
| `packages/queries` | Tenant-scoped reads and writes shared by the API and the dashboard | no |
| `packages/ai` | LLM providers, root-cause prompts | no |
| `packages/notify` | Slack, Discord, Teams, email and signed webhook delivery, tracker issues | no |
| `packages/plugin-host` | Loads plugins from `FLAKEMETRY_PLUGINS` and runs their hooks under a deadline | no |
| `packages/storage` | Object store for artifacts (S3, MinIO, in-memory) | no |
| `packages/eslint-config` | Shared lint rules | no |
| `packages/tsconfig` | Shared TypeScript presets | no |
| `packages/build-config` | Shared tsdown build presets, and the coverage settings every Vitest config uses; published packages are checked with publint and arethetypeswrong | no |

A test run travels like this:

1. A reporter records the run with the SDK and sends it: OTLP to `/v1/traces`, or JSON to
   `/v1/ingest`. The SDK never fails the test run over a delivery problem.
2. `apps/api/src/routes/ingest.ts` authenticates the token, validates against `contracts`,
   enqueues the batch in Postgres and answers `202`. `apps/api/src/app.ts` builds the server
   and puts the rate limits in front of every authenticated route; each area of the API
   registers its routes from its own module in `apps/api/src/routes/`.
3. `apps/worker/src/processor.ts` takes the batch (`FOR UPDATE SKIP LOCKED`), resolves each
   test's identity, stores executions, scores, updates rollups, and hands failures to
   `rca.ts`.
4. The dashboard and the REST API read through `packages/queries`, which scopes every query to
   one project.

## Everyday commands

```bash
pnpm build                                  # everything, through turbo
pnpm --filter @flakemetry/core test         # one package
pnpm lint && pnpm typecheck
pnpm format                                 # prettier is a separate CI step from eslint
pnpm exec turbo run test --force            # all packages at once, no cache
```

Workspace packages are consumed through their built `dist`. After changing `contracts` or
`core`, build it before type-checking whatever imports it.

## Tests

**Point the tests at a database.** Tests that need Postgres skip themselves when
`DATABASE_URL` is unset, so a run without it is green while testing about half of the code.
`REQUIRE_DB=1` turns an unreachable database into a failure instead:

```bash
DATABASE_URL="postgresql://flakemetry:flakemetry@localhost:5432/flakemetry?schema=public" \
  REQUIRE_DB=1 pnpm exec turbo run test --force
```

Each package migrates its own schema (`flakemetry_test_<package>`), so packages can run in
parallel without seeing each other's rows. Running them concurrently and uncached is
deliberate: that is how interference between suites shows up.

**Conventions the suite relies on:**

- Tests sit next to the code in `src/__tests__`.
- `packages/core` uses property tests (`fast-check`) for identity and scoring. A property
  that fails once in CI has found an input the code gets wrong; treat it as a bug, not as
  noise.
- Several tests guard a promise rather than a function: every `FLAKEMETRY_` variable the code
  reads is documented, every project query is tenant-scoped, every REST route is in the
  generated reference and the OpenAPI document, web and worker receive the same policy
  variables, the Policy form has an input for every field it saves, and reporter peer ranges
  do not narrow. When one fails, fix the drift it found. Do not loosen the test.
- A new test should fail without the change it covers. Revert the fix, watch it fail, put
  the fix back.

**Checks that run the real thing** live in `.github/workflows`: `stack` runs the README
quickstart, `reporters` runs every reporter inside its real runner against a live API and
worker, `backup` destroys and restores the database and restores dumps of older releases,
`dashboard` runs the browser tests against a production build, `demo-check` builds the public
demo from a small history, and `e2e` runs nightly.

### Browser tests

`apps/web-e2e` drives the dashboard in Chromium, against `next build && next start` and a real
database loaded with the demo dataset. It signs in the way Auth.js does with database
sessions: it writes a session for a seeded owner and a seeded member into the database and
hands the browser the cookie. The dashboard has no test-only way in, and the suite needs no
GitHub OAuth app.

A WebKit pass runs part of the suite again: signing in, the flaky board, a trace opened from
its test, saving the policy, and loading screenshots and badges. It runs over plain http on localhost, the way
`docker compose up` serves the dashboard, because WebKit treats a plain http localhost more
strictly than Chromium does: it applied `upgrade-insecure-requests` there and loaded nothing
(#521).

```bash
export DATABASE_URL="postgresql://flakemetry:flakemetry@localhost:5432/flakemetry?schema=public"
pnpm --filter @flakemetry/db exec prisma migrate deploy
pnpm demo
pnpm turbo run build --filter @flakemetry/web... --filter @flakemetry/web-e2e...
pnpm --filter @flakemetry/web-e2e exec playwright install chromium webkit
pnpm --filter @flakemetry/web-e2e e2e
```

`pnpm demo` replaces everything in that database, so point `DATABASE_URL` at one you can lose.
The suite starts the dashboard on port 3000, or uses one already running there. Set
`E2E_BASE_URL` to test another address, and open the last report with
`pnpm --filter @flakemetry/web-e2e e2e:report`. It also starts the API on port 4010, for the
badges, and a small object store on port 9010 that holds one screenshot. `E2E_API_PORT` and
`E2E_STORE_PORT` move them. A dashboard that was already running does not know these addresses,
so the tests of images fail against it. On Linux, install the browsers with
`--with-deps`.

`E2E_BROWSERS=chromium` leaves WebKit out of the config, not only out of the run. The
`dogfood` workflow sets it: with more than one project in the config, the Flakemetry reporter
gives every test the project name as a variant, which is part of a test's identity, so the
public demo's browser tests would all start a new history. `--project chromium` is not
enough, because the reporter counts the projects in the config, not the ones that run.

- Tests assert what the demo dataset guarantees: which test is quarantined, which one has an
  analysis, the order of the flaky board. They do not assert counts that change when the seed
  does. The suite adds a trace to the regression's latest failure, because the seed has none.
  It also adds two tests in a run of their own, older than the seed's, because the seed has
  neither: one that ran once, with a trace that also times starting the browser, and one with a
  full history of 60 executions.
- Every page is checked with axe, and a serious or critical violation fails it. One that
  cannot be fixed yet goes in `KNOWN_VIOLATIONS` in `apps/web-e2e/support/accessibility.ts`,
  with its reason. An entry that stops happening fails as well, so the list cannot go stale.
- A request to the dashboard that gets no answer at all, such as a stylesheet the browser
  could not fetch, fails the test that made it, in every browser. A cancelled request does
  not, and neither does a script a test without JavaScript never runs.
- A known defect is covered by a test marked `test.fail` with a link to its issue. When the
  defect is fixed, the test passes, Playwright reports that as a failure, and the mark comes
  off.
- Before trusting a new test, run it many times with
  `pnpm --filter @flakemetry/web-e2e e2e --repeat-each=5`. The `dashboard` workflow takes the
  same count when started by hand.

## Coverage

CI measures coverage on the Node 24 leg, for every package and with the database tests, and
writes a table per package to the job summary of every pull request and every `main` run. That
leg runs the whole suite on pull requests too, rather than only the affected packages, so a
pull request sees the same table `main` does. The coverage badge is the total line figure of
the latest `main` run, kept as a Shields endpoint on the `badges` branch. Coverage is reported,
not gated: there is no threshold, so there is nothing to tune the number towards.

The figure is Vitest's alone. The dashboard's pages and components are tested by the browser
suite in `apps/web-e2e`, which drives a production build in Chromium and WebKit, so the low
figure for `@flakemetry/web` describes its unit tests, not how much of the dashboard is tested.
The summary says so under the table.

To measure the same way on your machine:

```bash
DATABASE_URL="postgresql://flakemetry:flakemetry@localhost:5432/flakemetry?schema=public" \
  REQUIRE_DB=1 pnpm test:coverage
pnpm coverage:summary
```

`pnpm coverage:summary` prints the table CI writes, and fails when a package with a Vitest
suite left no summary behind. Each package also writes an HTML report to
`coverage/index.html`. For a single package, run
`pnpm --filter @flakemetry/core test --coverage`.

**What counts.** Every source file under each package's `src`, and the code that runs from
outside it: the database seeder (`packages/db/prisma/seed.ts`) and the public demo's scripts.
A file no test imports counts as 0%, not as absent. Left out of the denominator: tests and
everything beside them in `__tests__`, build output (`dist`), and the Prisma client, which is
generated into `node_modules`. Configuration files and the queries benchmark sit outside
`src` and are not measured. There is no other generated source in the tree to leave out.

A package counts only what its own tests reach: query code that the API tests exercise does
not raise the figure for `packages/queries`. The settings live in one place, `coverage()` in
`packages/build-config/vitest.js`, and a new package's `vitest.config.ts` takes them from
there.

## Changes that cross packages

**A new policy field.** Add it to `POLICY_DEFAULTS`, `POLICY_FIELDS` and
`projectPolicyInputSchema` in `packages/contracts/src/policy.ts`, including its environment
variable. Add the column in `packages/db`, the input on the Policy page
(`apps/web/src/app/projects/[projectId]/settings/policy/page.tsx`) and in
`updateProjectPolicy`, and pass the variable to both web and worker in both compose files.
Guard tests fail until every one of those is done.

**A database change.** Edit `packages/db/prisma/schema.prisma`, then
`pnpm --filter @flakemetry/db exec prisma migrate dev --name <what>`. Migrations must be
additive: the self-hosted upgrade path is "rebuild and restart", with no manual step.

**A REST route.** Describe it in `REST_ENDPOINTS` (`packages/contracts/src/rest.ts`) and
register it in `apps/api`. The API reference and `/openapi.json` are generated from that
table, and a test fails if the table and the registered routes disagree. Describe the body of its
answer in `answer`: the API tests fail when an answer has a field, a type or a status that the
description does not, and `answers.test.ts` needs a request and data that fill every field.

**A change to an existing REST route.** The `api-compatibility` workflow compares `/openapi.json`
with that of the newest product release and names each change that breaks a client. To see it
locally, build `@flakemetry/api...` in this checkout and in one of the release, then:

```bash
node scripts/openapi-document.mjs ../release /tmp/before.json
node scripts/openapi-document.mjs . /tmp/after.json
node scripts/openapi-compatibility.mjs v2026.12.21.2 /tmp/before.json /tmp/after.json
```

A real break belongs in `/v2`. When only the description got more exact and the server answers as
before, copy the line of the change into `apps/api/accepted-api-changes.json` with the reason. The
list counts for the release it names, so after the next product release it has no effect.

**A notification event.** Add it to `NOTIFICATION_EVENTS` in `packages/contracts` and
`NOTIFICATION_TYPES` in `packages/notify` (a test keeps them equal), emit it from the worker,
and give it a label on the notifications settings page.

**A published package.** Add a changeset (`pnpm changeset`) describing the change from the
point of view of someone who installs it.

## Asking for help

Questions and half-formed ideas go to
[Discussions](https://github.com/AKogut/flakemetry/discussions). If an issue labelled
[`good first issue`](https://github.com/AKogut/flakemetry/labels/good%20first%20issue) needs
more context than it has, ask on the issue before starting.
