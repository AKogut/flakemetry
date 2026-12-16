# Test identity

A test's value as telemetry depends on its history staying attached to it. If a test loses
its identity every time a file moves or a title is tweaked, its flaky score resets to zero
and the platform is blind exactly when a refactor is most likely to have introduced a
regression. The **test identity engine** keeps one stable identity across those changes.

## Why a naive key fails

The obvious identity — `filePath + suite + title` — breaks the moment any of those change.
Move `login.spec.ts` into a folder or rename `should log in` to `logs in`, and a naive key treats
it as a brand-new test with no history. Real codebases do both constantly.

## Multi-level resolution

Identity is resolved in levels, from strongest to weakest signal. The first level that
matches wins, and history is stitched onto the existing identity:

- **L1 — exact.** Same file path, suite, title, and parameters. The common case.
- **L2 — moved.** Same suite, title, and params but a different file path — the test moved.
  Matched by content so a file move keeps its history.
- **L3 — renamed.** Same file and suite but a changed title, matched by structural
  similarity so a rename does not fork the history.

Anything else starts a new identity.

## Parameters and variants

Parameters are part of the identity. Each set of them has its own history and its own score, and
the test's page lists the sets that share a suite and a title side by side. Adding a
parameter to a test that had none therefore starts a new identity.

A [variant](/guide/reporters#variants), such as the browser or platform, is a parameter. Each
one is scored separately, so a test that always fails on one browser reads as a failure there
and not as a flake everywhere.

Because identity is computed **server-side** from `filePath + suite + title + params`, the
resolution is identical no matter which reporter produced the run — Playwright, Vitest,
Jest, WebdriverIO, or a JUnit upload. The reporters never send a fingerprint; they send the raw
coordinates and the server decides.

## Confidence and history re-stitching

A rename is stitched with a confidence, the overlap of the two titles. When a stitch is wrong, or
one was missed, an owner or admin of the workspace corrects it on the test's page: **split** gives a
stitched history back its own identity, and **merge** joins two identities that are one test. Both
are recorded, and a merge can be undone.

To look for missed stitches in history that is already stored, the worker has a command. It only
prints what it would join until `--apply` is added:

```bash
pnpm --filter @flakemetry/worker restitch --project <projectId>
```

## Preferring a new identity to a wrong merge

A wrong merge is worse than a new identity, because it pours two tests' histories into one
score. A rename is matched only within the same file, suite and parameters, only when the old
and new titles have a word overlap of at least 0.5 (shared words over all distinct words), and
only when no second candidate comes within 0.2 of the best one. Anything less certain starts a
new identity. Parameters are hashed with their keys sorted, so the same parameters in another
order stay one identity.

Every stitch is stored with its level and its confidence, so an identity decision can be read
back and undone. The resolver is pure code in
[`packages/core/src/identity.ts`](https://github.com/AKogut/flakemetry/blob/main/packages/core/src/identity.ts),
with property-based tests: a moved file keeps its identity, a different title at the same path
does not, and parameter order never changes the hash.
