# Architecture

Flakemetry is a layered, event-driven platform with one governing constraint: **ingestion never blocks CI** (ADR-0004). This document is the code-adjacent architecture reference. The defects and decisions that shaped it are in the [engineering notes](https://akogut.github.io/flakemetry/engineering/), and the product vision of July 2026 is kept as a design document in the [wiki](https://github.com/AKogut/flakemetry/wiki/Product-Vision).

## System overview

```
┌──────────────────────────────────────────────────────────────────────┐
│  INGESTION EDGE                                                        │
│  reporters · CLI · OTLP endpoint · GitHub Action                       │
└────────────┬───────────────────────────────────────────────────────────┘
             │  OTLP over HTTP or gRPC (ADR-0002), idempotency key per run
             ▼
┌──────────────────────────────────────────────────────────────────────┐
│  INGESTION API  (apps/api)                                             │
│  authenticate → validate against contracts → enqueue → 202            │
└────────────┬───────────────────────────────────────────────────────────┘
             ▼  durable queue: Postgres FOR UPDATE SKIP LOCKED (ADR-0004)
┌──────────────────────────────────────────────────────────────────────┐
│  WORKERS  (apps/worker)                                                │
│  normalize spans → resolve test identity → update flaky score         │
│  → cluster failure signature → trigger AI RCA (async, budget-gated)   │
└────────────┬───────────────────────────────────────────────────────────┘
             ▼
┌──────────────────────────────────────────────────────────────────────┐
│  STORAGE                                                               │
│  PostgreSQL: relational core + JSONB + rollups   (packages/db)        │
│  S3/MinIO: artifacts (screenshots, videos, traces)                    │
└────────────┬───────────────────────────────────────────────────────────┘
             ▼
┌──────────────────────────────────────────────────────────────────────┐
│  READING  (packages/queries)                                           │
│  DASHBOARD (apps/web)  ·  REST API and tRPC (apps/api)                │
└──────────────────────────────────────────────────────────────────────┘
```

## Data flow

1. A reporter emits OTel spans per the test semantic conventions and exports OTLP/HTTP with a per-run idempotency key. Any other OpenTelemetry exporter can send the same spans over OTLP/HTTP, or over OTLP/gRPC to the API's own gRPC port, which hands them to the same code as `/v1/traces`.
2. `apps/api` authenticates the project token, validates the payload against `@flakemetry/contracts`, enqueues it and ACKs `202` immediately. An OTLP run that arrives in several exports is held by trace instead, and the worker assembles it into one batch once its `test.run` span has arrived (ADR-0011).
3. `apps/worker` dequeues with `SKIP LOCKED`, materializes `run` and `test_execution` rows, resolves the stable test identity, incrementally updates the flaky score (ADR-0003) and clusters the failure signature.
4. New failure signatures trigger asynchronous, budget-gated AI root-cause analysis; known signatures reuse the cached report at zero cost.
5. The dashboard and the API read through the same tenant-scoped queries in `packages/queries`, hitting rollups rather than raw executions for trends.

## Workspace map

The map of every app and package, with what each one does and which ones are published, is
kept in one place: the [development guide](https://akogut.github.io/flakemetry/contributing/development#where-things-live).
A test fails when it misses a workspace or marks one published that is not.

Dependency direction is strictly downward: apps depend on packages, packages depend on `contracts`, nothing depends on apps.

## Load-bearing decisions

| Decision | Record |
|---|---|
| Monorepo: pnpm workspaces + Turborepo, contracts as shared source of truth | [ADR-0001](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0001-monorepo-pnpm-turborepo.md) |
| OTel-native ingestion, tests as traces | [ADR-0002](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0002-otel-native-ingestion.md) |
| Explainable statistical flaky scoring, no black-box ML | [ADR-0003](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0003-explainable-flaky-scoring.md) |
| Async ingestion: 202 + durable Postgres queue | [ADR-0004](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0004-async-ingestion-202-queue.md) |
| Executions and spans stay in Postgres; no columnar store | [ADR-0005](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0005-executions-stay-in-postgres.md) |
| Error clustering by token overlap over a GIN index, not pgvector | [ADR-0006](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0006-lexical-error-clustering.md) |
| Cost of flakiness: measured CI time, assumed rates | [ADR-0007](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0007-measured-cost-of-flakiness.md) |
| Badges on their own read-only token, stored in the clear, rotatable | [ADR-0008](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0008-read-only-badge-tokens.md) |
| Throughput gated on round trips, not wall clock | [ADR-0009](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0009-throughput-gated-on-round-trips.md) |
| Sign-in through an identity provider, never a password | [ADR-0010](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0010-sign-in-through-an-identity-provider.md) |
| A run sent in several OTLP exports is held by trace and assembled once | [ADR-0011](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0011-assemble-otlp-runs-from-many-exports.md) |

New load-bearing decisions require a new ADR from [the template](https://github.com/AKogut/flakemetry/blob/main/docs/adr/template.md); superseded decisions are marked, never deleted.

## Cross-cutting rules

- **Multi-tenancy from day one**: `org_id` and `project_id` on every table that holds test data, indexed, even in single-tenant self-host. Tables about people, such as users, sessions and memberships, belong to no project.
- **Storage seams**: the queue sits behind an interface so a real broker can replace it at scale without touching producers or consumers. Executions and spans stay in Postgres; [ADR-0005](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0005-executions-stay-in-postgres.md) records the benchmark behind that.
- **Fail open at the edge**: reporters and the GitHub Action never fail a CI job because Flakemetry is unreachable.
- **Provider-agnostic AI**: hosted or local models are a config change, never a code change.
