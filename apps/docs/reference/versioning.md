# Versions and compatibility

Flakemetry has two kinds of versions:

- **Packages** on npm have semantic versions, one per package.
- **The platform** (api, worker, web and the database) has dated releases, such as `v2026.12.15`.

This page says what each promises, and which of those promises a test checks.

## At a glance

| What | Its version | What breaks only with a new major version |
| --- | --- | --- |
| `@flakemetry/*` packages | Semantic, per package | Exports, options, environment variables, commands, exit codes, the oldest Node version, the accepted runner versions |
| `flakemetry.yml` | That of the package that reads it | A file that is valid today stops being valid, or a key that works stops working |
| REST API | `/v1` in the path | An endpoint, a field or a status goes away or changes its meaning: that would be `/v2` |
| OTLP conventions | `0.1.0`, a number of their own | An attribute is renamed, removed or changes its meaning |
| Database | None. Migrations apply in order | Not applicable: see [Database migrations](#database-migrations) |

## Packages

The published packages are `contracts`, `core`, `sdk`, `cli`, `playwright-reporter`,
`vitest-reporter`, `jest-reporter`, `wdio-reporter` and `html-reporter`. From 1.0 they follow
[semantic versioning](https://semver.org/):

- **Major**: something you use stops working until you change it.
- **Minor**: something new, and everything that worked still works.
- **Patch**: a fix.

What counts is what a package documents: what its entry point exports, the options and
environment variables it reads, and for the CLI its commands, flags and exit codes. Anything
under `dist/` that the entry point does not export can change in any version: the `exports` of
each package admit only its entry points and `package.json`.

Each package has a number of its own, so the same number on two packages means nothing. A
package names the exact version of every other Flakemetry package it needs, so installing a
reporter always brings the `sdk` and `contracts` it was built with.

No test compares a package's exports with those of its last release. The bump is decided for each
change, in a changeset that a reviewer reads, and every release lists its changes in the
package's changelog.

## `flakemetry.yml`

The file has no version of its own. Its schema is part of `@flakemetry/contracts`, and the CLI and
the reporters read it, so what they accept is what their own versions accept.

- The schema refuses a key it does not know, which catches typos. A key added in a minor version
  is therefore refused by an older CLI or reporter: update the package first, then the file.
- A key that stops having an effect stays valid, so the file does not start failing. The CLI
  names such keys on stderr. The [configuration reference](/reference/configuration) lists them.

## REST API

Every endpoint that takes a bearer token is under `/v1`. Within `/v1` an endpoint can gain an
optional field in its request or a new field in its answer. A field that holds one word of a list,
such as a status, can gain a new word. A client should ignore fields it does not know, and be ready
for a word it does not know.

The [API reference](/reference/api) and `/openapi.json` are generated from one table, and a test
fails when that table and the registered routes disagree. So an endpoint cannot appear or
disappear without the reference saying so. The API tests also compare every answer they get with
the description, so a field the server sends is described and has the type the description says.

CI compares `/openapi.json` with that of the newest product release, and fails when a client that
works with the release could stop working:

- an endpoint, a parameter, a status or a field of an answer is gone;
- a field of an answer has another type, or can be missing;
- a request needs something it did not need, or takes less than before;
- a token that was enough is not enough any more.

It compares what the document says. A field that keeps its name and type and changes its meaning
still needs a reviewer to notice.

The API runs at the version of your instance, not of your packages. For results sent as a run
batch or over OTLP, the server ignores fields and attributes it does not know, so a newer
reporter that sends more than an older server knows is still accepted. A request that needs an
endpoint the server does not have yet gets a `404`. When you update both, update the server first.

The [tRPC procedures](/reference/api#trpc) are typed for TypeScript code in this repository. They
can change in any release, so build on the REST API.

## OTLP conventions

The [span and attribute conventions](/concepts/otel-conventions) have a number of their own, which
the reporters send as `flakemetry.contract_version`. It is `0.1.0` and has been since the first
version. It does not follow the packages to 1.0, because it counts something else: changes in what
an attribute means.

- A new optional attribute does not change the number. `flakemetry.trace.span_count` was added
  that way.
- A rename, a removal or a new meaning would change it, and the server would have to go on
  accepting what reporters already send.

Today the server takes any number of the form `x.y.z` and treats them all alike, because there has
only been one.

## Database migrations

Migrations only run forward, in order, and before the new version starts: the `migrate` service in
Docker Compose, a pre-install and pre-upgrade hook in the Helm chart. An upgrade applies every
migration it has not applied yet, so you can skip releases.

Migrations are additive: they add tables, columns and indexes, fill in data or relax a constraint.
That is what lets the previous version keep working while the new one rolls out, and lets you roll
the application back one release without touching the schema. One migration so far has removed
anything: in August 2026, before the first dated release, two counters that nothing read.

What CI checks:

- every migration applies in order to an empty database;
- the result is exactly the schema the code expects;
- a database lost completely comes back from a backup;
- a backup of the previous product release restores into this version, which then runs the
  migrations since.

What it does not check: an older release against a newer schema. There are no down migrations
either, so [take a backup](https://github.com/AKogut/flakemetry/blob/main/deploy/RUNBOOK.md#backups--disaster-recovery)
before you upgrade.

## Node and test runners

The packages need Node 22.15 or later. CI builds and tests them on the current Node 22, 24 and 26.
It also runs the Playwright, Vitest and Jest reporters on exactly 22.15.0, against a live server.

A reporter names the runner versions it accepts as a peer dependency. CI runs fewer than that:

| Reporter | Accepts | Runs in CI |
| --- | --- | --- |
| Playwright | `^1.44.0` | The latest 1.x in the lockfile |
| Vitest | 1.6 to 5 | 5 |
| Jest | 28 or later | 30 |
| WebdriverIO | 9 and 10 | 9 and 10 |

An accepted version that CI does not run is still supported: a bug report about it is welcome.

How a version is added or dropped:

- Accepting a new major version of a runner is a minor release of the reporter.
- Raising the oldest Node version, or no longer accepting a version of a runner, is a major release
  of every package it applies to, and the changelog names it.
- The usual reason is that the Node line or the runner version no longer gets fixes from its own
  project, or that a dependency Flakemetry needs has dropped it.

The platform's images bring their own Node, so none of this applies to a self-hosted instance.

## Product releases

A product release is dated: `v2026.12.15`, and `v2026.12.15.2` for a second one on the same day. It
is made when a package is published, and by hand when a fix touches only the api, the worker, the
dashboard or the base images. Its notes list the packages whose version changed since the release
before, the images built from the same commit, and the changes in between.

The date says when, not how much changed. What holds from one release to the next is what the
sections above say about `/v1`, the conventions and the migrations.

Package versions and release dates move separately. A package that did not change keeps its
version through any number of releases, and the release notes are where the two meet. Each release
also keeps [a copy of this documentation](https://akogut.github.io/flakemetry/versions) as it was that day.

## Which versions get fixes

The latest version of each package, and the latest release of the platform. Fixes are not
backported. See [SUPPORT.md](https://github.com/AKogut/flakemetry/blob/main/SUPPORT.md) and
[SECURITY.md](https://github.com/AKogut/flakemetry/blob/main/SECURITY.md).
