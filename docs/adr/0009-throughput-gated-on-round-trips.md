# ADR-0009: The throughput gate counts round trips, not milliseconds

- **Status**: accepted
- **Date**: 2026-08-18

## Context

#71 asked for documented throughput numbers and SLOs, and for a performance regression to fail
CI.

The regression that mattered was already known. Scoring a run took five queries and a
transaction per test (#236), and #275 batched it. The benchmark used there compared wall clock
before and after, as medians of three rounds, because a single sample had reported 1000 tests
getting slower when they had not. It showed 1000 tests going from 3.7 s to 2.1 s.

The first version of the gate in #278 failed on its first run, on something else:

```
ingestion: 1000 executions in 2173 queries
AssertionError: expected 2173 to be less than 1146
```

About two queries per test. `updateRollups` ran a `groupBy` and an upsert for every identity
and every suite: 551 `COUNT(*)` queries on `test_execution`, 500 inserts into
`daily_test_stats`, 50 suite aggregates and 50 inserts into `suite_daily`. The before-and-after benchmark could not have found this. Both sides were linear, and a
40% improvement on a shape that was still wrong looked like success.

## Decision

The gate counts the queries Prisma issues for one ingested run, at two sizes, against a real
Postgres:
[`apps/worker/src/__tests__/throughput.test.ts`](../../apps/worker/src/__tests__/throughput.test.ts).

- It ingests 200 tests and then 1000, and fails when the larger run needs twice the queries of
  the smaller one or more, or 200 queries or more.
- It prints the count for 1000 executions, so a pull request that changes it shows the number.
- The wall-clock figures are measured and written down in
  [`deploy/RUNBOOK.md`](../../deploy/RUNBOOK.md), but nothing asserts on them.

With the rollups batched, 1000, 3000 and 5000 executions each took 28 queries. In wall clock,
on one worker against a local Postgres, that was 0.6 s, 3.3 s and 8.4 s, down from 3.7 s,
11.6 s and 21.4 s.

### Memory

The number of queries says nothing about how much one of them returns. Scoring read the last 500
executions of every test of a run in one query. With 1000 tests that took 600 MiB, and the contract
allows 5000, while the chart gives the worker 768 MiB (#679).

Scoring now reads the history in chunks of 25,000 executions. A short history still takes one
query, and 5000 tests with 500 executions each take 100. The gate has a third case for this size.
It fills the history with one SQL statement, starts a worker in a process of its own with the heap
Node takes in the chart's container, and fails when that process runs out of heap or its peak
resident memory is over the limit in `values.yaml`. Before the chunks the same run needed 3.0 GB.
After them it takes 0.6 GB, about as much as a run of 5000 tests with no history.

Unlike a duration, this does not depend on how busy the runner is: a process that holds the whole
history cannot pass, and one that holds a chunk has room to spare.

## Alternatives considered

- **A wall-clock threshold.** On a shared CI runner it is itself a flaky test, which would be a
  poor thing to ship from a product about flaky tests. It measures the runner rather than the
  code, and its failures would look real, be unactionable, and end up ignored.
- **A before-and-after benchmark in the pull request.** It is what #236 used, and it missed a
  per-test loop that both sides shared.
- **A tight absolute budget.** A number tight enough to argue about is a number that fails on
  an unrelated feature. The ceiling of 200 is a trip wire for the shape of the work changing,
  not a budget to optimise against.
- **A soak test in the pull-request path.** A soak that runs for ninety seconds in CI would be a
  soak test in name only. It was left out of #278, and the repository has none.

## Consequences

- The gate gives the same answer on any hardware. It catches work that grows with the number of
  tests in a run, which is the regression that broke ingestion before (#234, #236, #278).
- It does not see a fixed number of queries getting slower. Read latency has its own benchmark,
  run by hand, recorded in [ADR-0005](0005-executions-stay-in-postgres.md).
- The memory case writes 2.5 million executions and takes about half a minute. It empties its test
  schema before and after.
- The gate needs a database. It is skipped without `DATABASE_URL`, so like every database test
  it relies on CI setting `REQUIRE_DB=1`.
