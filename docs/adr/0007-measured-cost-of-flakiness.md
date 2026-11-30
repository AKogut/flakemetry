# ADR-0007: The cost of flakiness is measured CI time priced at assumed rates

- **Status**: accepted
- **Date**: 2026-08-05

## Context

Every page answered how flaky a suite is: score, trends, MTTR. None answered what the
flakiness costs, which is the question that gets flaky-test work onto a roadmap (#212).

Part of that answer can be observed in test data and part cannot. How long a retry ran is
recorded on the execution. How much a CI minute costs, what an hour of a developer costs, and
how long a red build that meant nothing takes from someone are not in any test report. A figure
that mixes the two without saying which is which cannot be defended in a budget conversation,
and a number nobody can defend is worse than no number.

## Decision

The cost page keeps the measured half and the assumed half apart, and shows both
([`apps/docs/guide/cost.md`](../../apps/docs/guide/cost.md)).

- **Measured.** An attempt counts as a retry when an earlier attempt of the same test failed.
  Its wall-clock is CI time a reliable suite would not have spent. `daily_test_stats` and
  `suite_daily` carry `rerun_count` and `rerun_ms`, so the figure survives the retention of raw
  executions. The first attempt is never counted: it would have run either way.
- **Assumed.** Three settings turn time into money: CI cost per minute (default `0.008`, GitHub's
  published rate for a 2-core Linux runner), developer cost per hour (`75`), and minutes lost per
  interruption (`15`). They resolve through the usual precedence of defaults, dashboard and
  environment, and the page prints the rates it used and where each came from.
- **Rates are per project.** One instance holds several projects, and a browser suite on large
  runners does not cost what a unit suite costs. The environment variables override every
  project at once, for an instance whose projects share one runner fleet.
- **Quarantine credits back only the interruption.** A quarantined test still runs, so its CI
  minutes are not saved. What quarantine removes is a failure that interrupts somebody.

The rule for what counts as a retry was tightened in #443: a second attempt with no failure
before it, such as a passing test that ran again because its whole spec file was retried, no
longer counts. On the `mobile` demo project that took the stored figure from 9 retries to 5.

## Alternatives considered

- **Counting every attempt of a test that was retried.** The first attempt would have run in a
  reliable suite too, and counting it inflates every figure built on the column. A test in
  [`apps/worker/src/__tests__/rollups.test.ts`](../../apps/worker/src/__tests__/rollups.test.ts)
  pins it: a 1800 ms first attempt and a 1400 ms retry record 1400, not 3200.
- **Counting a quarantined test's CI time as saved.** It would roughly double the headline
  figure, and it would not survive the first person who asked how it was worked out. A test
  asserts the avoided figure has no CI component.
- **One set of rates per instance.** Simpler, and wrong as soon as an instance holds projects on
  different runners.
- **Rates kept off the page.** A figure whose assumptions are off-screen is not one anybody
  should take into a budget conversation.

## Consequences

- The page fills in only once a test is retried. A runner with retries disabled produces no
  rerun wall-clock, so there is nothing to attribute, and the docs say so.
- The money is only as good as the rates. The defaults describe a generic project, and the docs
  ask for them to be set before the figure is quoted. Setting the hourly cost to `0` reports CI
  spend alone.
- The measured half is computed as runs arrive and stored in the rollups, so it outlives the raw
  executions it came from.
