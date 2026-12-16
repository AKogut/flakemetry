# Flakemetry operations runbook

Operating a Flakemetry instance that people depend on: what to run, what to watch,
and what to do when it breaks. Deployment is via the [Helm chart](helm/flakemetry), against
a managed Postgres and an S3-compatible object store.

## Architecture recap

Three workloads, one governing constraint — **ingestion never blocks CI**:

- **api** — validates and enqueues runs, returns `202` immediately. Stateless; scales
  horizontally behind an HPA.
- **worker** — drains the Postgres-backed queue (`SKIP LOCKED`) and runs identity, flaky
  scoring, signature clustering, and AI RCA. Stateless; scales horizontally.
- **web** — Next.js dashboard. Reads Postgres directly. Stateless.

Managed dependencies: **Postgres** (relational + JSONB) and an
**object store** (artifacts). The queue is a table in Postgres, so there is no separate
broker to run.

## Service level objectives

| SLO                          | Target                        | Measured by                                   |
| ---------------------------- | ----------------------------- | --------------------------------------------- |
| Ingestion availability       | 99.9% of ingest requests      | non-5xx / total `flakemetry.http.server.duration` on `/v1/ingest*` and `/v1/traces` |
| Ingestion latency            | p99 `< 300ms` (enqueue only)  | share of those requests in the `le="300"` bucket |
| Processing lag               | p95 run processed `< 60s`     | `flakemetry.worker.time_to_processed`, accepted to processed |
| Dashboard availability       | 99.5%                         | non-5xx on web health + key queries           |
| Data durability              | no acknowledged run lost      | queue depth vs. processed count reconciliation |

The ingestion SLO is the important one: the `202` contract means a CI pipeline must never
wait on Flakemetry. Everything downstream (scoring, RCA) is allowed to lag under load and
catch up.

### Measured throughput

One worker against a local Postgres, a run of previously unseen tests — the worst case,
since every one needs an identity created and a first score:

| executions in one run | processed in | queries issued |
| --- | --- | --- |
| 1000 | 0.6s | 28 |
| 3000 | 3.3s | 28 |
| 5000 | 8.4s | 28 |

The query count is the number to watch. It is flat because nothing in the pipeline does
work per test any more, and `apps/worker/src/__tests__/throughput.test.ts` fails if that
changes — it ingests at two sizes and asserts the count does not grow with them.

**It counts round trips, not milliseconds, on purpose.** A wall-clock threshold on a shared
CI runner is itself a flaky test, which would be a poor thing to ship from a product about
flaky tests, and it would measure the runner rather than the code. Query count is
deterministic on any hardware and catches the regression that matters: work that scales
with the size of the suite.

## Error budget policy

- Ingestion availability burns from a **0.1%** monthly budget. If a rolling 1-hour burn
  would exhaust more than 5% of the month's budget, page.
- Processing lag is a **latency** objective, not availability: sustained lag drains no
  budget as long as the queue is draining. Alert (do not page) when p95 lag exceeds 60s for
  10 minutes; page only if the queue depth is monotonically increasing for 30 minutes
  (workers not keeping up — see below).

## Scaling

Ingestion and processing scale independently:

- **api** and **worker** ship with HPAs (CPU-target) in the chart. Ingestion spikes with CI
  volume; processing spikes with backlog. Because the queue is durable, the worker fleet can
  lag and recover without data loss.
- Raise `worker.autoscaling.maxReplicas` when queue depth is the bottleneck; raise
  `api.autoscaling.maxReplicas` when ingestion latency is. Watch Postgres connection count
  as you scale workers — each worker holds a small pool, so cap replicas below the
  database's `max_connections` (or front it with a pooler such as PgBouncer).

## Common operations

### Deploy / upgrade

Set `image.tag` in your values, a copy of
[`example-values.yaml`](helm/example-values.yaml), to the [release](https://github.com/AKogut/flakemetry/releases)
you are moving to, and install the chart from the same release:

```bash
git fetch origin tag v2026.12.16.2
git checkout v2026.12.16.2
helm upgrade --install flakemetry deploy/helm/flakemetry \
  -n flakemetry --create-namespace \
  -f my-values.yaml
```

Migrations run as a **pre-install/pre-upgrade hook** (`prisma migrate deploy`) before the
new pods roll. Migrations are additive by design, so a rolling upgrade never requires
downtime. The hook never seeds — production data is untouched.

With `latest` the tag in the Deployments never changes, so the same command migrates the
database and leaves the pods on the old image until you restart them:

```bash
kubectl rollout restart deployment -n flakemetry -l app.kubernetes.io/instance=flakemetry
```

### Roll back

```bash
helm history flakemetry -n flakemetry
helm rollback flakemetry <revision> -n flakemetry
```

A revision keeps the image tag it was installed with, so this returns to the release that
revision ran. `helm get values flakemetry -n flakemetry --revision <revision>` shows which one.
Without a revision, `helm rollback` goes back one.

This works only between two release tags. With `latest` every revision names the same tag, and
that tag already holds the newer image, so a rollback cannot bring the old one back. Set
`image.tag` to the release you want and upgrade to it instead.

Because migrations are additive and backward-compatible, rolling the app back one release
is safe without a schema rollback.

### Inspect the queue

Processing lag almost always traces to the queue. Check depth and the oldest unprocessed
job in Postgres, and confirm workers are running and not crash-looping
(`kubectl get pods -l app.kubernetes.io/component=worker`).

## Runbook: symptoms → actions

| Symptom                              | Likely cause                          | Action                                                                 |
| ------------------------------------ | ------------------------------------- | ---------------------------------------------------------------------- |
| `202` latency rising, 5xx on ingest  | api saturated or DB writes slow       | Confirm api HPA scaled; check DB CPU/connections; raise api max replicas |
| Queue depth climbing, lag rising     | worker fleet undersized or stuck      | Check worker pods healthy; raise worker max replicas; check DB pool     |
| Migrations hook failing on upgrade   | bad migration or DB unreachable       | Read the migrate Job logs; fix connectivity; migrations are idempotent  |
| Dashboard 5xx                        | web ↔ DB or web ↔ object store issue  | Check web pod logs; verify S3 public endpoint reachable from browser    |
| Artifacts 404 in the UI              | wrong `storage.publicEndpoint`        | Set a browser-reachable public endpoint; re-check bucket CORS           |
| AI RCA silent                        | budget spent or provider misconfigured | Expected once the daily token budget is spent; else check provider/key  |

## Backups & disaster recovery

Postgres is the system of record — the queue, all history, identities, and scores. Object
storage holds only artifacts, which degrade the UI when lost but never the intelligence.

### Targets

| | | |
| --- | --- | --- |
| **RPO** | one backup interval | Hourly `backup.sh` loses at most an hour of runs; a managed provider's point-in-time recovery brings this to seconds and is the better answer where it is available |
| **RTO** | minutes | `pg_restore` of a single-digit-gigabyte dump, plus the time to start three stateless services |

Both assume the dump is somewhere other than the machine that died. Nothing here copies it
off the box for you.

### Taking one

```bash
sh deploy/backup/backup.sh /var/backups/flakemetry
```

Custom format, not plain SQL: it restores selectively and refuses to load into a schema it
does not match, where a plain dump half-applies and looks like it worked. The script
refuses to keep a dump under a kilobyte, because that is what `pg_dump` writes when it
reaches nothing, and rotates to the last 14 (`FLAKEMETRY_BACKUP_KEEP`).

Put it on a timer and ship the result off the host:

```
0 * * * * cd /opt/flakemetry && sh deploy/backup/backup.sh /var/backups/flakemetry
```

To copy artifacts as well, point `FLAKEMETRY_BACKUP_MIRROR` at a host directory. The script
mirrors the bucket into it through the `createbuckets` service, which already holds the
MinIO credentials, so nothing extra has to be installed on the host. The mirror only adds and
overwrites: an artifact that retention has since pruned stays in the copy.

```bash
FLAKEMETRY_BACKUP_MIRROR=/var/backups/flakemetry/artifacts \
  sh deploy/backup/backup.sh /var/backups/flakemetry
```

`FLAKEMETRY_S3_BUCKET` (default `flakemetry-artifacts`) selects the bucket and
`FLAKEMETRY_MC_SERVICE` (default `createbuckets`) the service that runs `mc`.

### Restoring

```bash
sh deploy/backup/restore.sh /var/backups/flakemetry/flakemetry-20260818T101500Z.dump
sh deploy/backup/verify.sh
```

This **replaces** the database. `restore.sh` stops the services that write first, loads in a
single transaction so a failure leaves the old state rather than half the new one, and
starts them again. Restoring over a freshly migrated database is fine — the drop is part of
the same transaction.

`verify.sh` prints row counts per table. Run it before the backup and after the restore and
compare: a dump that loaded without error and a dump that carried the data are different
claims, and only counts tell them apart.

### The drill

`.github/workflows/backup.yml` runs the whole path on every change: boot, write a marker
row, back up, **destroy the volume**, bring the stack back, restore, and check the marker
returned and every table count matches.

It asserts the marker is *gone* after the volume is destroyed before claiming it was
recovered. Without that step a drill where the volume quietly survived would pass, and so
would one where the restore did nothing — the seeded database looks much like the backed-up
one, which is exactly how this check was found to be necessary.

### Artifact grants are bounded

A presigned upload is issued for a specific key, content type and **size**. A body that does
not match the declared `sizeBytes` is refused with `403`, so a grant meant for a screenshot
cannot be spent on a gigabyte — read a `403` there as the limit working, not as a
misconfiguration.

## Platform observability

The api and worker export their own metrics over OTLP when `FLAKEMETRY_SELF_OTEL_ENDPOINT`
is set (`selfTelemetry.otlpEndpoint` in the Helm chart). [`deploy/observability`](observability)
holds what reads them: a collector configuration, Prometheus recording and alert rules for
the SLOs above with unit tests, and a Grafana dashboard.

| Alert | Severity | Fires when |
| --- | --- | --- |
| `FlakemetryIngestErrorBudgetBurn` | page | over 3.6% of ingest requests fail for an hour and the last 5 minutes, which spends 5% of the month's budget in an hour |
| `FlakemetryIngestLatency` | ticket | under 99% of ingest requests answer within 300 ms for 10 minutes |
| `FlakemetryProcessingLag` | ticket | p95 accepted-to-processed is over 60 s for 10 minutes |
| `FlakemetryQueueNotDraining` | page | the queue grew throughout the last 30 minutes |
| `FlakemetryWorkersStalled` | page | runs are queued and no worker completed one for 15 minutes |
| `FlakemetryRunsDeadLettered` | ticket | an accepted run was given up on after its retries |
| `FlakemetryTelemetryMissing` | ticket | the api or worker stopped exporting, so the other alerts are blind |
