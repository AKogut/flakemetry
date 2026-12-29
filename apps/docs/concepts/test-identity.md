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
- **L2 — moved.** Same suite, title, and params but a different file path, and the known test is
  no longer in its old file. Matched by content so a file move keeps its history.
- **L3 — renamed.** Same file and suite but a changed title, matched by structural
  similarity so a rename does not fork the history.

Anything else starts a new identity.

## The same name in two files

`renders` in `src/cart.test.ts` and `renders` in `src/login.test.ts` are two tests. A new path with a
known name is a move only when the known test is gone, so Flakemetry first looks for it in the same
code: in the run itself and in the other runs of that commit, which covers shards and re-runs. A test
that is still there did not move, and the new path starts its own history. Runs from a laptop are
compared only with themselves, because the commit does not say what was on disk.

When more than one known test could be the one that moved, or more than one new path could be where
it went, the file name decides. A folder that moves keeps the history of every file in it, also when
they all have a test called `renders`. If the names do not give exactly one pair, every new path
starts a new history.

Shards arrive in any order, and a run can hold only some of the files. Then a new file can look like
a move at first, because the old one has not been seen yet. The first run that shows both puts it
right: the new file gets its own identity and takes the runs that came through it, and the old one
keeps the rest. It is recorded as a split without a user. Two tests that a person merged stay merged.

Earlier versions did not look for the old file and joined such tests. They are separate again from
their next run on. When many of them have a long history, it takes a few runs until all are. Their old runs stay with one of them, because nothing recorded which file each run
came from, and the score of that test recovers as new runs replace them.

## Parameters and variants

Parameters are part of the identity. Each set of them has its own history and its own score, and
the test's page lists the sets that share a suite and a title side by side. Adding a
parameter to a test that had none therefore starts a new identity. Values inside lists and objects
count too, and the order of the keys does not.

Earlier versions ignored the keys inside nested objects, so cases such as `{ user: { role: 'admin' } }`
and `{ user: { role: 'guest' } }` shared one history. They are separate from their next run on. The
case that was reported first keeps the shared history and the quarantine, and each other case starts
a new one. The old runs stay together, because nothing recorded which case each of them was.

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

Every execution keeps how it was matched to its test. A split takes the runs that came through that
stitch, and undoing a merge gives back the runs of the merged test, also those that arrived after the
merge. For runs stored before this was kept, a split goes by date and takes everything since the
stitch.

The daily history moves with the test, also for the days whose runs
[retention](/reference/data-governance#retention) has already removed. A merge adds the days of the
two tests together. Undoing it gives both tests the days they had before, and what arrived since goes
to the test it belongs to. When those newer runs are already pruned, nothing says which of the two
tests they were, so their counts stay with the test that remained.

A split can only divide the days whose runs are still stored. On a day that is partly pruned, the new
test gets what its stored runs show and the original test keeps the rest. Older days stay whole with
the original test. The same holds when the worker separates two tests by itself.

Earlier versions built the history again from the stored runs alone, so a merge, a split or an undo
removed every older day. Those days cannot be brought back. A merge made by such a version can still
be undone: the days it has now stay with the remaining test, and the restored test gets what its
stored runs show.

A merge keeps what was known about the merged test:

- **Quarantine.** A decision that a person made about the merged test holds for the remaining one. When
  somebody decided about both, the decision about the remaining test stays, and the audit log names
  the one that was dropped. When nobody decided about either and the scorer had quarantined the merged
  test, the remaining one is quarantined until the scorer decides on the joined history.
- **Plugin signals.** They move to the remaining test, unless the same plugin already reports the same
  code there.
- **Tracker issue.** See [When tests are merged](/guide/tracker#when-tests-are-merged).

Undoing the merge gives each test back what it had, and the merged test returns under its old address.
What a person decided after the merge stays with the remaining test. Merges of merged tests are undone
one by one, the newest first.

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

A word is a run of letters and numbers in any alphabet, and an emoji counts as a word of its own.
Languages written without spaces, such as Japanese, Chinese or Thai, give one long word for a whole
phrase, so a renamed test there mostly starts a new identity. Join the two with a
[merge](#confidence-and-history-re-stitching) on the test's page.

A new title is compared with the 5,000 tests of the same file, suite and parameters that were seen
last. The limit matters only for a file whose titles change on every run, for example because they
hold a date or a random number. The search as a whole has a limit too, about a second of work for each
run. A run that renames thousands of tests with very long, similar titles can reach it. The titles that
are left start new identities, and the worker's log says how many they are.

Every stitch is stored with its level and its confidence, so an identity decision can be read
back and undone. The resolver is pure code in
[`packages/core/src/identity.ts`](https://github.com/AKogut/flakemetry/blob/main/packages/core/src/identity.ts),
with property-based tests: a moved file keeps its identity, a different title at the same path
does not, two tests of one run never get the same identity, and parameter order never changes the
hash.
