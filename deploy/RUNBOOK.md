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
| Ingestion availability       | 99.9% of ingest requests      | non-5xx / total `flakemetry.http.server.duration` on `/v1/ingest*` and `/v1/traces`, exports over gRPC included |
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

With an `https://` address in `auth.url`, an upgrade from `v2026.12.29` or an earlier release signs
everyone out of the dashboard once, because the sign-in cookies have new names.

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
| No api reports metrics               | every api pod down, or the metrics path broken | Request `/health` on the api's public address. No answer: check the pods, their logs and the ingress. An answer: check `FLAKEMETRY_SELF_OTEL_ENDPOINT` and the collector |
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
| **RTO** | minutes | `pg_restore` of a single-digit-gigabyte dump, the migrations since it was taken, and the time to start three stateless services |

Both assume the dump is somewhere other than the machine that died. Nothing here copies it
off the box for you.

### Which stack the scripts work on

`backup.sh`, `restore.sh` and `verify.sh` run `docker compose`, which in the root of the
repository means the quickstart stack. On a host that runs [`deploy/compose`](compose), name
that stack first. The commands below then work as written:

```bash
export FLAKEMETRY_COMPOSE="docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env"
```

### Taking one

```bash
sh deploy/backup/backup.sh /var/backups/flakemetry
```

Custom format, not plain SQL: it restores selectively and refuses to load into a schema it
does not match, where a plain dump half-applies and looks like it worked.

The dump is written as `flakemetry-<time>.dump.partial`. It gets its real name only after
`pg_dump` has finished and `pg_restore` has read the file to its end. A dump that fails is
deleted, the script exits with an error, and the dumps from before stay. It also refuses a dump
under a kilobyte, because that is what `pg_dump` writes when it reaches nothing.

After a good dump the script removes the oldest ones and keeps 14. `FLAKEMETRY_BACKUP_KEEP`
sets another number, 1 or more. The dump it has just taken always stays, and so does a file
with a name of your own, such as `flakemetry-before-upgrade.dump`.

Versions of the script that wrote no `.partial` files kept the file of a failed dump under a real name.
Such a file still counts as a dump. This prints the ones that cannot be read:

```bash
for dump in /var/backups/flakemetry/flakemetry-*.dump; do
  ${FLAKEMETRY_COMPOSE:-docker compose} exec -T postgres \
    pg_restore --file=/dev/null < "$dump" 2>/dev/null || echo "$dump"
done
```

Put the backup on a timer and ship the result off the host. Cron does not read your shell's
variables, so the line for a `deploy/compose` host names the stack itself:

```
0 * * * * cd /opt/flakemetry && FLAKEMETRY_BACKUP_KEEP=168 FLAKEMETRY_COMPOSE="docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env" sh deploy/backup/backup.sh /var/backups/flakemetry
```

For the quickstart stack, leave `FLAKEMETRY_COMPOSE` out.

A dump holds everything the database does, sessions included, so the script makes its files and
folders readable only by the account that runs it. Ship them as that account. Dumps and folders made by
`v2026.12.29` or an earlier release keep the permissions they had. Close them once:

```bash
chmod -R go-rwx /var/backups/flakemetry
```

The number of dumps and the time between them decide how far back you can go. 168 hourly dumps are a
week. The default 14 would be 14 hours, and a loss noticed the next day would have no dump from
before it.

To copy artifacts as well, point `FLAKEMETRY_BACKUP_MIRROR` at a host directory. The script
mirrors the bucket of the bundled store into it through the `createbuckets` service, which already
holds the credentials, so nothing extra has to be installed on the host. The mirror only adds and
overwrites: an artifact that retention has since pruned stays in the copy. A store outside the stack
is not mirrored. Use what that store offers for backups.

```bash
FLAKEMETRY_BACKUP_MIRROR=/var/backups/flakemetry/artifacts \
  sh deploy/backup/backup.sh /var/backups/flakemetry
```

The bucket is the one the stack uses. `FLAKEMETRY_S3_BUCKET` selects another, and
`FLAKEMETRY_MC_SERVICE` (default `createbuckets`) the service that runs `mc`.

### Restoring

```bash
sh deploy/backup/restore.sh /var/backups/flakemetry/flakemetry-20260818T101500Z.dump
sh deploy/backup/verify.sh
```

This **replaces** the database, and the dump may be older than the version you run now:

1. It reads the dump to its end. A damaged file stops here, before anything is touched.
2. It stops the api, the worker and the dashboard.
3. It loads the dump into a new database next to the current one, and runs the migrations of
   the installed version on it.
4. It puts the new database in place of the current one with two renames in one transaction, and
   deletes the old one.
5. It starts the services, with the images that `FLAKEMETRY_IMAGE_TAG` names.

If a step fails, or you interrupt it, the script deletes the new database, starts the services
again and exits with an error. Nothing touches the current database before step 4, so it is as it
was.

The disk of Postgres needs room for both databases at once. The script holds back 64 MB of it
while it works, because Postgres cannot start on a full disk. If the disk fills up, it gives
that space back, and Postgres comes up with the old database.

Only a script that is killed with `kill -9`, or together with the machine, cannot clean up. The
database is as it was then too, but the services stay stopped: bring the stack up again with
`up -d`. The next restore removes what the killed one left.

`verify.sh` prints row counts per table, and exits with an error if it cannot count them. Run it before the backup and after the restore and
compare: a dump that loaded without error and a dump that carried the data are different
claims, and only counts tell them apart.

The script does not touch the artifacts. When the bucket was lost too, put the copy that
`FLAKEMETRY_BACKUP_MIRROR` made back into it:

```bash
${FLAKEMETRY_COMPOSE:-docker compose} run --rm -T \
  -v /var/backups/flakemetry/artifacts:/mirror:ro --entrypoint /bin/sh createbuckets -c '
    mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null &&
    mc mb --ignore-existing "local/$S3_BUCKET" &&
    mc mirror /mirror "local/$S3_BUCKET"'
```

It adds what is missing and overwrites nothing. The store takes the files for new ones, so
retention counts their days from now, and it no longer knows their content type.

### The drill

`.github/workflows/backup.yml` runs the whole path on every change: boot, write a marker
row, back up, **destroy the volume**, bring the stack back, restore, and check the marker
returned and every table count matches.

It asserts the marker is *gone* after the volume is destroyed before claiming it was
recovered. Without that step a drill where the volume quietly survived would pass, and so
would one where the restore did nothing — the seeded database looks much like the backed-up
one, which is exactly how this check was found to be necessary.

A second job starts the published images of an older release, fills the database, backs it up, and
restores that dump into the version under test. It does so for the latest release and for one from
before `20261201120000_otlp_trace_staging`, a migration whose tables refer to `project`. Then it
checks that a dump cut in half and a dump whose migrations fail both leave the rows and the
services as they were. To run it yourself, in a compose project of its own:

```bash
bash scripts/drill-upgrade-restore.sh v2026.12.16
```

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
| `FlakemetryApiMetricsMissing` | page | no api has reported its metrics for 5 minutes. Either all of them are down, or the ingestion alerts are blind |
| `FlakemetryTelemetryMissing` | ticket | no worker has reported its metrics for 10 minutes |

### Probe it from outside

These alerts are built from what the api and the worker say about themselves, and they travel through
your collector and your Prometheus. When the cluster, its network or the collector is down, there may
be nobody left to page. An expired certificate or a wrong DNS record does not show in them at all,
because the pods are fine and only the clients are cut off.

So let something outside the cluster request the public addresses as well: an uptime service, or
Prometheus' blackbox exporter on another host.

| Request | Expect | Page after |
| --- | --- | --- |
| `https://<api host>/health` | `200` with `"service":"api"` | 3 failures in a row, a minute apart |
| `https://<dashboard host>/health` | `200` with `"service":"web"` | the same, or a ticket, since ingestion does not need the dashboard |

`/health` says that the process answers. It does not touch Postgres, so a database outage shows in
`FlakemetryIngestErrorBudgetBurn` instead, once runs arrive and fail.
