# Contributing to Flakemetry

Thanks for helping. This file holds the rules. The
[development guide](https://akogut.github.io/flakemetry/contributing/development) covers the
rest: setup, a map of the repository, how the tests work, and the changes that touch more than
one package.

## Finding something to work on

- Issues labelled [`good first issue`](https://github.com/AKogut/flakemetry/labels/good%20first%20issue)
  are scoped to one package and say where to start.
- [`help wanted`](https://github.com/AKogut/flakemetry/labels/help%20wanted) issues are larger,
  but the design is settled.
- Before starting anything bigger, open a
  [Discussion](https://github.com/AKogut/flakemetry/discussions/categories/ideas) or comment on
  the issue, so two people do not build the same thing.

## Development setup

```bash
git clone https://github.com/AKogut/flakemetry.git
cd flakemetry
pnpm install
pnpm build
cp .env.example .env
echo "AUTH_SECRET=$(openssl rand -base64 32)" >> .env
docker compose up -d postgres
```

Building the repository needs Node 22.18 or later and pnpm 10+ (the `packageManager` pin resolves the exact pnpm version through corepack). The published packages need Node 22.15 or later: the reporter smoke job runs the Playwright, Vitest and Jest reporters on exactly that version.

## Workflow

Trunk-based development. Branch from `main`, keep branches short-lived and scoped to one issue:

```
<type>/<issue-number>-<short-kebab-summary>
```

Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `ci`, `build`, `chore`, `spike`. Commits follow [Conventional Commits](https://www.conventionalcommits.org/). See the [Branching & Git Workflow](https://github.com/AKogut/flakemetry/wiki/Branching-and-Git-Workflow) wiki page for the full rules.

## Running the tests

**`pnpm test` without a database passes while skipping more than half the suite.** Every test
that touches Postgres is guarded by `describe.skipIf(!hasDb)`, so a run with no `DATABASE_URL`
reports every task green while roughly half of the tests were skipped.

Scoring, tenant isolation, erasure, the queue — none of it ran. Point the tests at the
database `docker compose up` already started, and set `REQUIRE_DB=1` so a database that is
unreachable fails loudly instead of quietly skipping:

```bash
DATABASE_URL="postgresql://flakemetry:flakemetry@localhost:5432/flakemetry?schema=public" \
  REQUIRE_DB=1 pnpm test
```

The summary should report `0 skipped`.

Each package migrates its own test schema on the way in, so there is nothing to set up first.

Two things worth knowing when a change looks fine and is not:

- `pnpm exec turbo run test --force` runs the packages **concurrently and without the cache**.
  Serial cached runs hide interference between suites; this is how a Prisma upgrade was caught
  writing to the wrong schema.
- Prefer proving a guard by breaking what it guards. A test that passes because it stopped
  looking passes exactly as convincingly as one that works.

## Before opening a pull request

```bash
pnpm build
pnpm lint
pnpm typecheck
pnpm format:check
DATABASE_URL="postgresql://flakemetry:flakemetry@localhost:5432/flakemetry?schema=public" REQUIRE_DB=1 pnpm test
```

CI runs the same tasks with turbo affected filtering; all checks must be green before merge.
`pnpm format:check` is a separate step and is the one most often forgotten — run `pnpm format`
before pushing.

## Changesets

Every PR that touches a published package must include a changeset. The published ones are:

`@flakemetry/contracts` · `core` · `sdk` · `cli` · `playwright-reporter` · `vitest-reporter` · `jest-reporter` · `wdio-reporter` · `html-reporter`

A test in `apps/api` checks this list against the workspace, so it cannot drift from what is
actually published.

```bash
pnpm changeset
```

Pick the affected packages, choose the semver bump, and describe the change from a consumer's perspective. [Versions and compatibility](https://akogut.github.io/flakemetry/reference/versioning) lists what counts as breaking and so needs a `major`. Internal packages (`db`, apps, shared configs) do not need changesets.

Merged changesets accumulate on `main` until someone cuts a release:

```bash
git switch -c release/$(date +%F) origin/main
pnpm changeset version
node scripts/release-examples.mjs --write
git commit -am "chore: version packages"
gh pr create --title "chore: version packages" --fill
```

`release-examples.mjs` puts the name of the newest product release into the examples that people copy:
the values of the chart, the runbook and two guides. CI fails on a pull request in which they name a
release older than the last but one. A pull request that bumps a package counts as a release already,
so a version pull request without this step does not pass.

Merging that pull request publishes every bumped package to npm with provenance, tags it, and
creates its GitHub release. The `release` workflow does this with the built-in `GITHUB_TOKEN`
and never opens pull requests itself. One job builds and packs the packages with no rights at all.
The next one has the rights to publish, checks that each archive matches the repository, and runs no
code of a dependency. npm accepts its publish through trusted publishing: each
package names `AKogut/flakemetry`, `release.yml` and the `release` environment as its trusted
publisher. So no personal token is stored in the repository or has to be rotated. Changesets
merged after a version pull request was cut wait for the next one.
A new package lands at `0.0.0` with a changeset and is held back from publishing until its first
version pull request gives it a real version. npm trusts a workflow only for a package that
already exists, so a maintainer publishes that first version once by hand from the version
branch and adds the package's trusted publisher before the pull request merges.

### Product releases

The `release` workflow also makes the dated [product release](https://akogut.github.io/flakemetry/reference/versioning#product-releases)
whenever a package version on `main` differs from the one in the newest product release. The api, the
worker, the dashboard, `db` and the base images are not packages, so a change in them alone makes no
release. Make one by hand when a merged fix there should reach people who pin a release, and always
for a security fix: run the `product release` workflow on `main` from the Actions tab.

It releases the newest commit on `main`, or the one whose full SHA you give it. That commit must be
on `main` and ahead of the newest release.

If a run stops halfway, re-run it, or run `product release` for the same commit. A release that
exists is kept, and the image names, `v1` and the documentation copy are finished.

## Dependency updates

Dependabot proposes updates weekly, each release at least five days after it came out. Security
updates do not wait. The [`dependency-updates`](.github/workflows/dependency-updates.yml) workflow
runs daily and squash-merges a Dependabot pull request when all of these hold:

- every update in it is minor or patch, or moves only the digest of an image;
- every check on its last commit has finished and none failed;
- every commit in it is Dependabot's own;
- it changes nothing under `.github/workflows/` or `.github/actions/`.

Two images wait for a person from the start. Dependabot does not propose a new major version of
Postgres, because a new major cannot open the volume of the old one. It proposes nothing for the
object store either: it cannot compare tags like `RELEASE.2026-12-07T07-00-00Z`. Look at the
[releases of `pgsty/silo`](https://github.com/pgsty/silo/releases) from time to time, and change the
tag in both compose files.

Everything else waits for a person, and the run's summary says why. Convert a pull request to a
draft to hold it back. Start the workflow by hand to see the verdicts without merging anything. A
merge made with the workflow's token starts no `push` workflow, so the run then starts the ones
`main` needs. The rules are in `scripts/dependency-updates.mjs`, and CI runs their tests with
`node --test 'scripts/**/*.test.mjs'`.

## Scheduled runs

A failure in a pull request is seen there. A failed scheduled run has no such place, so the
[`scheduled-alert`](.github/workflows/scheduled-alert.yml) workflow watches every workflow that has a
`schedule`. When a scheduled run does not succeed, it opens an issue with the job, the step, the run
and the commit, and assigns it to the owner of the repository.

- A workflow has one open issue at a time. The next failure adds a comment, and the next scheduled
  run that succeeds closes it. So does the same run, when you start it again and it succeeds.
- A run started by hand, by a push or by a pull request opens nothing. Neither does a run that was
  cancelled because a newer one replaced it.
- When you give a workflow a `schedule`, add its name to the list in `scheduled-alert.yml`. A test
  fails until you do.

To see what it says about one run, start the workflow by hand with the id of the run. It posts
nothing unless you clear `dry-run`. The rules are in `scripts/scheduled-alert.mjs`.

## Code style

- Code should read clearly on its own. Do not add comments that narrate what the code does.
  When the reason for something cannot be seen from the code, name things so it can, or put
  the reasoning in the commit message and the pull request, where reviewers read it.
- Prettier and ESLint are enforced in CI (`pnpm format`, `pnpm lint`)
- Tests colocate with the package they cover
