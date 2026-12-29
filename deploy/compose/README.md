# Single-host deployment

One VPS, TLS included, nothing exposed but the proxy. This is the smallest thing that is
honestly a deployment rather than a demo.

The repository root's `docker-compose.yml` is the quickstart — it publishes ports and ships
development passwords. Use this directory when a domain points at the machine.

## What you need first

- **A VPS.** 2 vCPU / 4 GB is a comfortable start: Postgres, three Node services, the object store
  and Caddy. Disk follows retention — a suite of a few thousand executions a day fits in tens of
  gigabytes at 90-day retention, and artifacts dominate if you keep video. 90 days is the default
  here for executions and artifacts, also when the variables are not set. To keep everything, set
  `FLAKEMETRY_EXECUTION_RETENTION_DAYS=0`: artifacts then stay as well.
- **Three DNS A records**, all pointing at the machine, all resolving *before* you start.
  Caddy orders certificates on first boot and a record that is not live yet fails the order.

  | Name | Serves |
  | --- | --- |
  | `flakemetry.example.com` | the dashboard |
  | `api.flakemetry.example.com` | ingestion and the read API — this is `FLAKEMETRY_ENDPOINT` |
  | `artifacts.flakemetry.example.com` | the object store |

  Three names rather than one with path routing because the dashboard and the API both answer
  on `/health`, and `flakemetry doctor` probes exactly that to tell an unreachable endpoint
  from a rejected token.

  The store needs a host of its own because an HTML report runs its scripts there. The sign-in
  cookies of the dashboard belong to the dashboard's host alone, so any three names will do. If
  other applications of yours use cookies for all of `example.com`, give the store a name under
  another domain, such as `flakemetry-artifacts.example.net`.

- **A GitHub OAuth app** (Settings → Developer settings → OAuth Apps):
  - Homepage `https://flakemetry.example.com`
  - Callback `https://flakemetry.example.com/api/auth/callback/github`

## Bring it up

```bash
git clone https://github.com/AKogut/flakemetry.git
cd flakemetry
cp deploy/compose/.env.example deploy/compose/.env
$EDITOR deploy/compose/.env          # nothing has a working default, by design

docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env pull
docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env up -d
```

The stack refuses to start with a secret missing rather than falling back to the
quickstart's password:

```
required variable POSTGRES_PASSWORD is missing a value: set POSTGRES_PASSWORD
```

Check it:

```bash
curl -sf https://api.flakemetry.example.com/health     # {"status":"ok","service":"api"}
```

Then open the dashboard and sign in with GitHub. **The first account to sign in becomes the
owner** — do this yourself, immediately, before the host is discoverable.

## Where the images come from

`docker compose pull && docker compose up -d` is the normal path. Every push to `main`
publishes `ghcr.io/akogut/flakemetry-api`, `-worker`, `-web` and `-migrate` for `linux/amd64`
and `linux/arm64`, so the machine never runs the Next.js and TypeScript build, which is slow
on 2 vCPU and can run out of memory on 4 GB. The clone is still what provides this compose
file, the Caddyfile and the backup scripts.

Each image is tagged `latest`, which follows `main`, and with its full commit sha. A
[product release](https://github.com/AKogut/flakemetry/releases) adds its own name, starting with
`v2026.12.15`. Set `FLAKEMETRY_IMAGE_TAG` in `.env` to a release to stay on it. To upgrade,
change it to a newer release and run the two commands above. To roll back, put the previous
release there and run them again. With `latest` there is no older image to go back to.

To build from source instead, add `--build`. A later `pull` replaces what you built.

```bash
docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env up -d --build
```

**A failed pull does not stop the stack.** These services keep their `build:` section, so
Compose only warns and the next `up` compiles from source on the host, which is the slow path
this exists to avoid. If `pull` prints `Some service image(s) must be built from source`,
find out why before going on. `up -d --no-build` turns that into an error.

## Your first project and token

In the dashboard:

1. Name the workspace and the project. The slug is derived from the project name:
   lowercased, every non-alphanumeric run becomes `-`, trimmed, capped at 48 characters.
   Typing `playwright-ecommerce-framework` gives exactly that slug.
2. **Settings → Ingest tokens → Create**, with the **`ingest`** scope only. Copy it now; only
   a hash is stored, so it cannot be shown again.
3. **Settings → Policy** — set the repository to `owner/name` if you want tracker issues, and
   confirm the retention windows.

Add a second token with the **`read`** scope only if something needs to query the API. Keep
them separate: a credential in CI that can also read is a credential that leaks more when it
leaks.

## Wiring a repository

Two secrets on the repository: `FLAKEMETRY_ENDPOINT` (`https://api.flakemetry.example.com`)
and `FLAKEMETRY_TOKEN`.

```yaml
jobs:
  test:
    strategy:
      fail-fast: false
      matrix:
        shard: [1, 2, 3, 4, 5, 6, 7]
    steps:
      - uses: actions/checkout@v4
      # …setup…
      - name: Run tests
        run: npx playwright test --shard=${{ matrix.shard }}/7
        env:
          FLAKEMETRY_OUTPUT_FILE: flakemetry-results.json

      - name: Upload to Flakemetry
        if: always()
        uses: AKogut/flakemetry/.github/actions/flakemetry@v1
        with:
          token: ${{ secrets.FLAKEMETRY_TOKEN }}
          endpoint: ${{ secrets.FLAKEMETRY_ENDPOINT }}
```

`if: always()` matters: results are most worth having when the suite failed. The upload never
fails the job.

Each shard lands as its own run, correlated by CI run id — the shard index and total are
detected from the environment, not configured.

### Rate limits

600 requests per minute per project. A run costs roughly two requests per job — one ingest,
one presign for *all* of that job's artifacts, since artifact bodies go straight to object
storage and never touch the API — plus up to ten polls if you use the PR-comment action.
Seven shards is around thirty requests: about five per cent of the window.

The counter lives in each API process's memory, so with more than one API replica the real
ceiling is 600 × replicas and is not shared. On a single host the number is exact. It is not
configurable from the environment.

Two more limits are counted per client address. An address that gets 100 `401`s in a minute,
from a missing or wrong token, is refused with `429` until that minute is over, before its
token is even looked up, and that includes any valid token it sends. Every address also has a
ceiling of 10,000 requests a minute. `/health`, the badges and `/openapi.json` are outside
both.

The client address only means something if the API can see it. Every request arrives from
Caddy, so this stack sets `FLAKEMETRY_TRUST_PROXY=uniquelocal`: the API believes the
`X-Forwarded-For` of a peer on a private network, which is where Docker puts Caddy, and
Caddy replaces whatever `X-Forwarded-For` the client sent with the address it sees. Without
it every client would share Caddy's address, and one CI job with a revoked token would lock
out every other job for a minute. If you put a CDN in front of Caddy, set `trusted_proxies`
in the Caddyfile and add the CDN's ranges to `FLAKEMETRY_TRUST_PROXY` in `.env`. The
[configuration reference](../../docs/configuration.md#rate-limits-and-the-client-address)
explains both settings and what goes wrong when they are wrong.

## OpenTelemetry over gRPC

The api also serves OTLP over gRPC on its own port, `4317`, and Caddy routes it on the API
hostname: a request whose `Content-Type` is `application/grpc` goes to `h2c://api:4317`, and
everything else to the HTTP port as before. Caddy terminates TLS and speaks HTTP/2 to clients,
which gRPC needs, and plaintext HTTP/2 to the api. So an OpenTelemetry Collector's `otlp`
exporter, or an SDK with `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`, needs only the hostname and port
443:

```yaml
exporters:
  otlp_grpc/flakemetry:
    endpoint: api.flakemetry.example.com:443
    headers:
      authorization: Bearer ${env:FLAKEMETRY_TOKEN}
```

The answers are not compressed, since gRPC compresses messages itself. Caddy sets
`X-Forwarded-For` on the gRPC request as it does for HTTP, so `FLAKEMETRY_TRUST_PROXY` covers
both, and the rate limits count each client by its own address. To turn gRPC off, remove
`FLAKEMETRY_OTLP_GRPC_PORT` from the api's environment.

## Operations

```bash
docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env logs -f worker
docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env pull
docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env up -d
```

Migrations run as a one-shot `migrate` service before the apps start, and are additive, so an
upgrade is `git pull`, to keep this compose file in step with the images, then the last two
commands above.

An upgrade from `v2026.12.29` or an earlier release signs everyone out of the dashboard once,
because the sign-in cookies have new names. Nothing else changes: accounts, roles and tokens stay.

**Logs are bounded.** Each container keeps up to five files of 20 MB, and Docker deletes the oldest
one after that. The api writes two lines for each request, health checks included, so its 100 MB hold
about 170,000 requests: almost three weeks of health checks alone, less with traffic. The whole stack stays
under 1 GB. Set `FLAKEMETRY_LOG_MAX_SIZE` and `FLAKEMETRY_LOG_MAX_FILES` in `.env` to keep more or
less, and run `up -d`. It recreates the containers, and a new container starts with an empty log. To
send the logs somewhere else, give the services another `logging` driver in a compose override file.

**Back up Postgres.** It is the system of record — history, identities, scores, the queue.
Artifacts are regenerable; the database is not.

```bash
export FLAKEMETRY_COMPOSE="docker compose -f deploy/compose/docker-compose.yml --env-file deploy/compose/.env"
sh deploy/backup/backup.sh /var/backups/flakemetry
```

Put it on a timer and **ship the result off the box** — a backup on the machine that dies
is not one. Nothing in this stack copies it for you. The [runbook](../RUNBOOK.md#taking-one) has
the cron line for this stack.

Restoring, with the same variable set, is `sh deploy/backup/restore.sh <dump>` followed by
`sh deploy/backup/verify.sh`. A dump of an older release works too: the migrations since then run
as part of the restore. If the restore fails, the database stays as it was and the services start
again. CI runs the whole path on every change. It destroys the database volume and brings the
instance back from a dump, and it restores dumps of older releases into this stack. See the
[runbook](../RUNBOOK.md#backups--disaster-recovery) for RPO/RTO and the reasoning.

## Verified, and what that covers

This stack has been run end to end — not only `docker compose config`:

| | |
| --- | --- |
| Only Caddy publishes | 80 and 443; Postgres and the object store are reachable only inside the network |
| Both apps answer `/health` | `{"service":"api"}` and `{"service":"web"}` on their own hostnames, which is why they are separate hostnames |
| Artifacts round-trip | presign → `PUT` → presigned `GET` returns the same bytes |
| OTLP over gRPC through Caddy | with this Caddyfile in `caddy:2-alpine` 2.11.9 and the api image, a collector's `otlp_grpc` exporter over TLS stored a run, and one split into four exports, identical to the same runs sent over HTTP; a client that failed 100 tokens while claiming the collector's address in `x-forwarded-for` was refused, and the collector was not |
| The object store refuses unsigned requests | `403 AccessDenied` on a plain `GET` |

That run built the images from source. The published images were pulled and started on arm64 on
2026-12-21, with a user, a database and a bucket of other names. Both apps answered `/health` through
Caddy, the cron line of the runbook wrote a dump, and `restore.sh` brought back a row deleted after
it. CI starts the published amd64 images of older releases in its restore drill.

**A presigned upload is bound to the size it was issued for.** A body larger than the
declared `sizeBytes` is refused with `403`, so a grant for a screenshot cannot be spent on a
gigabyte. Worth knowing before you read a `403` as a misconfiguration.

The one thing local testing cannot cover is certificate issuance: Caddy uses an internal
certificate for a `.localhost` name and only talks to Let's Encrypt for a real domain. Point
the DNS records at the host before the first start, or the initial order fails.

## The bundled object store

The `minio` service runs [Silo](https://github.com/pgsty/silo), the maintained fork of MinIO. The
service, its volume and the `MINIO_*` settings keep the old name. Older versions of this stack ran
`pgsty/minio`, which gets no more releases.

The upgrade is the usual one: `git pull`, then `pull` and `up -d`. Silo opens the volume as it is,
and nothing is copied or converted. Uploads and downloads fail for the few seconds in which the
container is replaced. To have a copy of the files first, run a backup with
[`FLAKEMETRY_BACKUP_MIRROR`](../RUNBOOK.md#taking-one) set.

To go back, check out the earlier compose file and run `up -d` again. `pgsty/minio` of 2026-08-04
reads the volume after Silo of 2026-12-07 has written to it. Later releases of Silo may change
that, so read their notes before you count on it.

## Use another object store

S3, R2 or any other S3-compatible store can replace the bundled one. Create the bucket there, then
add to `.env`:

```bash
FLAKEMETRY_BUNDLED_STORE=0
FLAKEMETRY_S3_ENDPOINT=https://s3.eu-central-1.amazonaws.com
FLAKEMETRY_S3_REGION=eu-central-1
FLAKEMETRY_S3_ACCESS_KEY_ID=...
FLAKEMETRY_S3_SECRET_ACCESS_KEY=...
S3_BUCKET=flakemetry-artifacts
```

`FLAKEMETRY_BUNDLED_STORE=0` leaves the bundled store and its bucket job out. `up -d` applies the
change. The volume of the bundled store stays. The files in it do not move by themselves: copy them
to the new bucket under the same keys before you switch, or the dashboard links to files that are
not there.

Compose still asks for `ARTIFACTS_DOMAIN`, `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD`, so leave them
in `.env`. Nothing uses the last two any more. Caddy orders a certificate for `ARTIFACTS_DOMAIN`: set
it to `artifacts.localhost` if you remove its DNS record.

`FLAKEMETRY_BACKUP_MIRROR` copies only the bundled store, so leave it out and use what your store
offers for backups.

Set `FLAKEMETRY_S3_ENDPOINT` to the hostname your CI runners and browsers connect to. SigV4 signs
the `Host` header, so a URL signed for `minio:9000` is rejected the moment a browser presents the
public name. That is why every service here signs against the public artifact host even for traffic
that never leaves the machine. When the services reach the store by another name than the runners
and browsers do, set `FLAKEMETRY_S3_PUBLIC_ENDPOINT` to the name that those use.
