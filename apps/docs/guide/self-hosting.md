# Self-hosting

Flakemetry self-hosts with a single `docker compose up`. The compose stack runs the
ingestion API, worker, dashboard, PostgreSQL, and an S3-compatible object store for artifacts.

## Prerequisites

- Docker with Compose v2
- A GitHub OAuth app for dashboard sign-in (below)

## Bring the stack up

```bash
git clone https://github.com/AKogut/flakemetry.git
cd flakemetry
cp .env.example .env
echo "AUTH_SECRET=$(openssl rand -base64 32)" >> .env
docker compose up
```

The dashboard is on [localhost:3000](http://localhost:3000) and the ingestion API on
[localhost:4000](http://localhost:4000), seeded with demo runs.

The demo dataset is only written when the database is empty, so restarting the stack keeps
everything you have ingested. Use [`pnpm demo`](#see-it-in-60-seconds) when you do want a clean
slate.

When a port is taken, change it in `.env` together with the address that names it:

| Port | Address |
| --- | --- |
| `WEB_PORT` | `AUTH_URL`, and the callback of the OAuth app below |
| `API_PORT` | `FLAKEMETRY_PUBLIC_API_URL`, for the badges |
| `MINIO_PORT` | `FLAKEMETRY_S3_PUBLIC_ENDPOINT`, for uploads and for the files a page shows |
| `POSTGRES_PORT` | `DATABASE_URL`, for the commands you run outside the containers |

## GitHub sign-in

Sign-in uses GitHub OAuth. Create an OAuth app with callback
`http://localhost:3000/api/auth/callback/github`, then set `AUTH_GITHUB_ID` and
`AUTH_GITHUB_SECRET` in `.env`. The first account to sign in adopts the seeded workspace.

## See it in 60 seconds

The stack starts with the demo dataset — one project's worth of history with a stable test, two
flaky tests, and a regression that AI RCA explains. Walk the story in the dashboard:

1. **Flaky board** — the tests that have flaked or failed, ranked by a transparent score, worst
   first.
2. **Test detail** — that score broken into reason codes (same commit different result ·
   pass-on-rerun · …).
3. **RCA panel** — the `orders` regression, explained with a likely cause and a suggested
   fix.

To go back to that dataset later, run this in the folder of the repository. It needs Node 22.18 or
later and pnpm:

```bash
pnpm install
export DATABASE_URL="postgresql://flakemetry:flakemetry@localhost:5432/flakemetry?schema=public"
pnpm demo
```

`pnpm demo` deletes everything you have ingested, and the projects with their tokens. The members of
the workspace keep their access and their roles. Teams and open invitations go.

## Point an OpenTelemetry exporter at it

The [reporters](/guide/reporters) send their spans themselves. A suite instrumented with plain
OpenTelemetry can send to `/v1/traces` directly, as long as its spans follow the
[OTel test conventions](/concepts/otel-conventions): a `test.run` span, a `test.case` span for
each execution, and the run attributes on the resource. Both OTLP/HTTP encodings are taken, so the
`http/protobuf` default of the Java, Go, Python and .NET SDKs and of the collector's `otlphttp`
exporter works as it is:

```bash
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://localhost:4000/v1/traces
export OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_TRACES_COMPRESSION=gzip
export OTEL_EXPORTER_OTLP_TRACES_HEADERS="Authorization=Bearer%20fmk_..."
```

The token is a project token with the `ingest` scope, and `%20` is the space between `Bearer` and
the token, which the variable needs percent-encoded. `http/json` works the same way.

The batch span processor can keep its defaults. It exports 512 spans at a time, so a run reaches
the API as several requests, in whatever order they arrive. The API holds them by trace until the
`test.run` span has come, waits 15 seconds for the exports still in flight, and stores the run as
if it had arrived in one request. Flush the provider when the run is over, as any short-lived
process has to, or the last spans never leave it. A span that arrives after its run was stored is
answered with a partial success saying so, which the SDK logs as a warning, and a trace whose
`test.run` span never arrives is listed on the runs page after 6 hours.
[Runs in several exports](/concepts/otel-conventions#runs-in-several-exports) has the details,
and the [encodings](/concepts/otel-conventions#encodings) section lists what the API answers to
each request.

### Over gRPC

The quickstart also serves OTLP over gRPC on port `4317`, the port exporters default to, so the
`grpc` protocol works too:

```bash
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://localhost:4317
export OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=grpc
export OTEL_EXPORTER_OTLP_TRACES_INSECURE=true
export OTEL_EXPORTER_OTLP_TRACES_COMPRESSION=gzip
export OTEL_EXPORTER_OTLP_TRACES_HEADERS="authorization=Bearer%20fmk_..."
```

The endpoint has no path, `http://` and `INSECURE=true` mean plaintext, which is what the
quickstart serves on `localhost`, and the header is the same token. Elsewhere the API serves gRPC
only when `FLAKEMETRY_OTLP_GRPC_PORT` is set, and is reached through TLS:
[`deploy/compose`](https://github.com/AKogut/flakemetry/tree/main/deploy/compose) routes gRPC on
the API's own hostname, port 443, and the Helm chart has `api.otlpGrpc` and `ingress.otlpGrpc`.

A collector that already sends traces elsewhere needs one more exporter, its `otlp` exporter
(`otlp_grpc` in recent releases), with its defaults:

```yaml
exporters:
  otlp_grpc/flakemetry:
    endpoint: api.flakemetry.example.com:443
    headers:
      authorization: Bearer ${env:FLAKEMETRY_TOKEN}
```

The run arrives the same over gRPC as over HTTP, split into as many exports as the batch processor
or the collector makes. [Transports](/concepts/otel-conventions#transports) lists what the API
answers over gRPC: the codes the OTLP specification gives, with the delay to retry after when a
limit or backpressure refuses an export.

Behind an OpenTelemetry Collector, which retries a failed export for up to five minutes, raise
`FLAKEMETRY_OTLP_GRACE_MS` on the worker to the collector's retry time, so a retried export still
counts toward its run.

## Configuration

Every knob — artifact storage, retention, scoring policy, AI provider — is an environment
variable. See the [Configuration reference](/reference/configuration) for the complete
list, and the [Threat model](/reference/threat-model) for the transport and token
hardening story.

### Root-cause analysis on your own hardware

To keep failure data on your machines, point the worker at an Ollama server:

```bash
FLAKEMETRY_AI_RCA=true
FLAKEMETRY_AI_PROVIDER=ollama
FLAKEMETRY_AI_ENDPOINT=http://ollama:11434
FLAKEMETRY_AI_MODEL=qwen2.5:7b
```

Without `FLAKEMETRY_AI_ENDPOINT`, the worker reads `OLLAMA_HOST` as Ollama does, with or
without a scheme. A GPU is not required. On four CPU cores a 7B model takes up to about a
minute an analysis, and the Ollama provider allows two minutes by default
(`FLAKEMETRY_AI_TIMEOUT_MS`). Analyses stop when four fifths of a job's lease has passed, four
minutes by default, so a run with many new failures may leave some of them unanalysed. Raise
`FLAKEMETRY_QUEUE_VISIBILITY_MS` to give each run more time. The temperature defaults to `0`
and Ollama gets a fixed seed, so a failure gets the model's most likely explanation rather than
a different one on each run.

## Production deployment

### One host

The compose stack above is the quickstart: it publishes ports and ships development
passwords, and its ports bind to loopback for that reason — Docker publishes straight past
the host firewall, so on a machine with a public address the quickstart would put Postgres
on the internet.

[`deploy/compose`](https://github.com/AKogut/flakemetry/tree/main/deploy/compose) is the
version you point a domain at: Caddy terminating TLS with automatic certificates, nothing
published but the proxy, and a refusal to start when a secret is missing rather than a
fallback to the development password. Its
[README](https://github.com/AKogut/flakemetry/blob/main/deploy/compose/README.md) covers DNS,
the OAuth app, backups, and why the object store needs a public hostname even for traffic
that never leaves the machine.

### Behind a proxy

The ingestion API limits failed tokens and requests per client address, so it has to know
the client's address. Clients that connect to it directly, as in the quickstart, need nothing.
Behind a reverse proxy, a load balancer or an ingress controller, every connection comes from
the proxy, and `FLAKEMETRY_TRUST_PROXY` tells the API which peers to believe when they name
the client in `X-Forwarded-For`. `deploy/compose` sets it for Caddy, and the Helm chart sets it
for an ingress controller through `api.trustProxy`. Left unset behind a proxy, all clients
share the proxy's address and one bad token locks out everyone for a minute. Set where clients
can reach the API directly, it lets a client claim any address and slip both limits. The
[Configuration reference](/reference/configuration#rate-limits-and-the-client-address) has the
values it takes and the limits themselves.

### Verify an image before you run it

Every push to `main` publishes `ghcr.io/akogut/flakemetry-api`, `-worker`, `-web` and
`-migrate` for `linux/amd64` and `linux/arm64`, tagged `latest` and with the full commit sha.
A [product release](https://github.com/AKogut/flakemetry/releases) adds its own name to the images of
the commit it released, starting with `v2026.12.15`. Deploy a release: its tag never moves, while
`latest` follows `main` and cannot be rolled back.

Each image is built by the [`images`](https://github.com/AKogut/flakemetry/blob/main/.github/workflows/images.yml)
workflow and carries a signed build provenance attestation, so you can check that the image
you pull was built from this repository by that workflow:

```bash
gh attestation verify oci://ghcr.io/akogut/flakemetry-api:v2026.12.29 --owner AKogut
```

Use the tag you deploy in place of `v2026.12.29`, and repeat for `worker`, `web` and `migrate`.
The command exits non-zero when the image has no attestation from a workflow in an `AKogut`
repository. To accept only this repository's image workflow, add
`--signer-workflow AKogut/flakemetry/.github/workflows/images.yml`.

Each image also carries an SPDX SBOM and BuildKit's own SLSA provenance for each
architecture:

```bash
docker buildx imagetools inspect ghcr.io/akogut/flakemetry-api:v2026.12.29 --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/akogut/flakemetry-api:v2026.12.29 --format '{{ json .Provenance }}'
```

### The user in the containers

The processes of the four images run as user 1000, not as root, and the images hold no package
manager. They cannot change their own code. A file you mount into them, such as a
[plugin](/guide/plugins#loading-plugins) or the certificate that `NODE_EXTRA_CA_CERTS` names, has to
be readable for that user.

### Many hosts

For a horizontally scaled hosted environment there is a **Helm chart** in
[`deploy/helm/flakemetry`](https://github.com/AKogut/flakemetry/tree/main/deploy/helm/flakemetry):
stateless `api`/`worker`/`web` with HorizontalPodAutoscalers, a pre-install migration hook,
and ingress — running against a managed Postgres and object store. The
[deploy guide](https://github.com/AKogut/flakemetry/blob/main/deploy/README.md) walks the
path from zero to a running environment, and the
[runbook](https://github.com/AKogut/flakemetry/blob/main/deploy/RUNBOOK.md) covers SLOs,
scaling, and upgrades.

On AWS, the [Terraform module](https://github.com/AKogut/flakemetry/tree/main/deploy/terraform/aws)
provisions the managed pieces the chart expects:

- PostgreSQL 16 on RDS, private and encrypted, reachable only from the security groups you
  name;
- an artifact bucket that is private, encrypted and TLS-only;
- S3 access through an IAM role for the release's service account, or an access key.

It writes the chart values that connect them. That includes the RDS certificate authority
as `database.caBundle`, so the pods verify the database's certificate rather than just
encrypting to it.

### Watching Flakemetry itself

The api and worker report their own health as OpenTelemetry metrics: ingest latency and
errors, how long runs wait and take to process, queue depth, and worker failures. Locally:

```bash
FLAKEMETRY_SELF_OTEL_ENDPOINT=http://otel-collector:4318 \
  docker compose --profile observability up -d
```

adds an OpenTelemetry Collector, Prometheus with the SLO alert rules, and Grafana on
`http://localhost:3001` with the **Flakemetry platform** dashboard. Grafana's own default
sign-in, `admin`/`admin`, asks for a new password the first time.

In production, point `FLAKEMETRY_SELF_OTEL_ENDPOINT` (the chart's
`selfTelemetry.otlpEndpoint`) at your collector, and load the rules and the dashboard from
[`deploy/observability`](https://github.com/AKogut/flakemetry/tree/main/deploy/observability)
into your own Prometheus and Grafana.
