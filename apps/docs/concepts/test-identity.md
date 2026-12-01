# Test identity

A test's value as telemetry depends on its history staying attached to it. If a test loses
its identity every time a file moves or a title is tweaked, its flaky score resets to zero
and the platform is blind exactly when a refactor is most likely to have introduced a
regression. The **test identity engine** keeps one stable identity across those changes.

## Why a naive key fails

The obvious identity — `filePath + suite + title` — breaks the moment any of those change.
Move `login.spec.ts` into a folder, rename `should log in` to `logs in`, or parameterize a
test, and a naive key treats it as a brand-new test with no history. Real codebases do all
three constantly.

## Multi-level resolution

Identity is resolved in levels, from strongest to weakest signal. The first level that
matches wins, and history is stitched onto the existing identity:

- **L1 — exact.** Same file path, suite, title, and parameters. The common case.
- **L2 — moved.** Same suite, title, and params but a different file path — the test moved.
  Matched by content so a file move keeps its history.
- **L3 — renamed.** Same file and suite but a changed title, matched by structural
  similarity so a rename does not fork the history.
- **L4 — parameterized.** Data-driven cases are grouped so a bucket of parameters rolls up
  to one logical test rather than fragmenting the score across every input.

A [variant](/guide/reporters#variants), such as the browser or platform, is a parameter. Each
one is scored separately, so a test that always fails on one browser reads as a failure there
and not as a flake everywhere.

Because identity is computed **server-side** from `filePath + suite + title + params`, the
resolution is identical no matter which reporter produced the run — Playwright, Vitest,
Jest, WebdriverIO, or a JUnit upload. The reporters never send a fingerprint; they send the raw
coordinates and the server decides.

## Confidence and history re-stitching

Higher levels (moved, renamed) carry a confidence signal, and manual merge/split plus
history re-stitching let a human correct the rare mismatch. Those controls are being
expanded on the [roadmap](https://github.com/users/AKogut/projects/14).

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
