# Deploying Flakemetry

`docker compose up` (see the root README) is the path for local and small self-hosted use.
This directory is the path for a **hosted, horizontally scaled** environment: a Helm chart
for Kubernetes plus an operations runbook.

- [`helm/flakemetry`](helm/flakemetry) — the chart (api, worker, web, migrations, HPAs, ingress).
- [`helm/example-values.yaml`](helm/example-values.yaml) — a documented production values file.
- [`RUNBOOK.md`](RUNBOOK.md) — SLOs, scaling, upgrade/rollback, and symptom→action runbook.

## From zero to a running environment

Flakemetry needs a managed **Postgres** and an S3-compatible **object store**. The chart
never bundles a database — production uses your managed services. The queue is a Postgres
table, so there is no separate broker.

### 1. Provision dependencies

- A Postgres 16 database.
- An S3 bucket (or compatible) plus access credentials.

On AWS, [`terraform/aws`](terraform/aws) creates both. It writes the chart values that
connect them: the database URL with its CA bundle, the bucket, and an IAM role for the
service account or an access key.

### 2. Choose the images

The chart references four images (`flakemetry-api`, `flakemetry-worker`, `flakemetry-web`,
`flakemetry-migrate`), built from the repository [`Dockerfile`](../Dockerfile) targets. Every
push to `main` publishes them to `ghcr.io/akogut` for `linux/amd64` and `linux/arm64`, tagged
`latest` and with the full commit sha, each with a signed build provenance attestation
([verify an image](https://akogut.github.io/flakemetry/guide/self-hosting#verify-an-image-before-you-run-it)).
A [product release](https://github.com/AKogut/flakemetry/releases) adds its own name to the images of
the commit it released, starting with `v2026.12.15`, and that tag never moves.

Set `image.tag` to a release. An upgrade and a rollback are then a move between two releases
([runbook](RUNBOOK.md#common-operations)). The chart's default, `latest`, follows `main` and is
there for a first try. Every pod pulls it again when it starts, so two pods can run different
builds, and a rollback cannot bring the old image back. `image.pullPolicy` is empty by default,
which means `Always` for `latest` and `IfNotPresent` for any other tag.

To run your own build instead, push the targets to your registry, then set `image.registry` /
`image.repository` / `image.tag`:

```bash
for target in api worker web migrate; do
  docker build --target "$target" -t "registry.example.com/team/flakemetry-$target:$TAG" .
  docker push "registry.example.com/team/flakemetry-$target:$TAG"
done
```

### 3. Configure values

Copy [`helm/example-values.yaml`](helm/example-values.yaml) and fill in the database URL,
object-store credentials, `auth.secret` (`openssl rand -base64 32`), GitHub OAuth app, the
image tag, and your hostnames. Inject secrets from your secret manager, or point
`existingSecret` at a pre-created Kubernetes Secret and set nothing sensitive in values. The
chart reads these keys from it:

| Key | In place of | Needed |
| --- | --- | --- |
| `database-url` | `database.url` | Always. The migration job reads it too |
| `auth-secret` | `auth.secret` | Always |
| `s3-access-key-id`, `s3-secret-access-key` | `storage.accessKeyId`, `storage.secretAccessKey` | Unless the service account has an IAM role |
| `auth-github-id`, `auth-github-secret` | `auth.githubId`, `auth.githubSecret` | For sign-in with GitHub |
| `ai-api-key` | `ai.apiKey` | With `ai.enabled`, for a model that asks for a key. Ollama does not |

A key that is missing counts as an empty value. Without one of the first two, the pods that read it
stay in `CreateContainerConfigError`.

For sign-in through your own OIDC provider, set `AUTH_OIDC_ISSUER`, `AUTH_OIDC_ID` and
`AUTH_OIDC_SECRET` in `web.extraEnv`. An entry can take its value from the same Secret:

```yaml
web:
  extraEnv:
    - name: AUTH_OIDC_ISSUER
      value: https://login.example.com/
    - name: AUTH_OIDC_ID
      value: flakemetry
    - name: AUTH_OIDC_SECRET
      valueFrom:
        secretKeyRef:
          name: flakemetry-credentials
          key: auth-oidc-secret
```

On AWS S3, `storage.region` alone gives the address of the bucket: leave `storage.endpoint` and
`storage.publicEndpoint` empty. For another store, set the endpoint, `storage.publicEndpoint` when
CI runners and browsers reach the store by another address, and `storage.forcePathStyle: true`.
Without path style, uploads go to `https://<bucket>.<host>/`, which needs a DNS name and a
certificate of its own.

An HTML report runs its scripts on the host of the store. Never serve the store on the host of the
dashboard, and set `auth.url` to the `https://` address of the dashboard: its sign-in cookies then
belong to that host alone. If other applications of yours use cookies for all of your domain, give
the store a name under another one, such as `flakemetry-artifacts.example.net`.

`ai.enabled` connects the worker to a model. It does not force the analysis on: every project can
turn it off on its Policy page, where it is on by default. To decide for all projects, set
`FLAKEMETRY_AI_RCA` to `true` or `false` in both `worker.extraEnv` and `web.extraEnv`. The
environment wins over the Policy page, and that is also why `ai.dailyTokenBudget`, when set, is the
cap for every project.

Notifications, tracker issues and badges link to the dashboard, and the Badges page prints the
address of the api. The chart takes them from `auth.url` and, with `ingress.enabled`, from
`ingress.api.host`. Set `publicUrls.dashboard` and `publicUrls.api` when people use other addresses,
or when the api is reached without this Ingress. Without an address of the api, the Badges page
prints `http://localhost:4000`.

Check `api.trustProxy` against how clients reach the api. The api counts failed tokens and
requests per client address, and behind an ingress controller every connection comes from
the controller's pods, so the api has to believe the `X-Forwarded-For` they send. The default,
`uniquelocal`, trusts the private ranges, where most clusters put those pods. If your pod
network is outside them, set the pod CIDR. If clients connect to the api Service directly,
through a `LoadBalancer` or `NodePort` Service, set `false`, or a client can name any address
it likes. The address is only as good as what the controller itself sees: behind a cloud load
balancer, that is the client only with `externalTrafficPolicy: Local` on the controller's
Service or with the PROXY protocol, and otherwise a node. [Rate limits and the client address](../docs/configuration.md#rate-limits-and-the-client-address)
covers what goes wrong either way.

The example sets `nginx.ingress.kubernetes.io/proxy-body-size: 8m` on the Ingress. The api takes
request bodies of up to 8 MiB, and ingress-nginx refuses anything over 1 MB unless it is told
otherwise. A run with long errors or many tests passes 1 MB easily. The ingress then answers `413`,
the reporter prints that the upload was skipped, and the run is missing from the dashboard while
the CI job stays green. Screenshots, video and traces do not count: they go straight to the object
store. With another ingress controller, or a proxy or CDN in front of it, look up its own limit and
set it to at least 8 MiB.

ingress-nginx itself gets no more releases since March 2026. The chart does not depend on it: set
`ingress.className` and `ingress.annotations` for the controller you run.

A new value of a secret or of `database.caBundle` reaches the pods with `helm upgrade`. Each
deployment has a checksum of them in its pod annotations, so the upgrade replaces the pods when one
of them changed, and leaves them alone when none did. With `existingSecret` the chart does not see
the values. Restart the deployments yourself after you change that Secret:

```bash
kubectl -n flakemetry rollout restart deploy -l app.kubernetes.io/instance=flakemetry
```

To take OTLP over gRPC as well, for an OpenTelemetry Collector's `otlp` exporter or an SDK set
to `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`, set `api.otlpGrpc.enabled`. The api then listens on
`api.otlpGrpc.port`, `4317`, as plaintext HTTP/2, and its Service gets an `otlp-grpc` port
with `appProtocol: kubernetes.io/h2c`, which a collector inside the cluster can export to as
`flakemetry-api.<namespace>:4317` with `tls.insecure: true`. That is the Service of a release
called `flakemetry`, as in step 4. A release whose name does not contain `flakemetry` has
`<release>-flakemetry-api` instead. To reach it from outside the cluster, also set
`ingress.otlpGrpc.enabled`. That adds a second Ingress on
`ingress.api.host` (or `ingress.otlpGrpc.host`) for the path
`/opentelemetry.proto.collector.trace.v1.TraceService` only, annotated
`nginx.ingress.kubernetes.io/backend-protocol: GRPC` so that ingress-nginx speaks gRPC to the
pod, while the first Ingress keeps HTTP for everything else on the same host. Annotations are
per Ingress, which is why it is a separate one. ingress-nginx serves gRPC to clients only over
TLS, so give the host a certificate in `ingress.tls` or `ingress.otlpGrpc.tls`, and the exporter
connects to `<host>:443`. ingress-nginx passes `X-Forwarded-For` to a gRPC backend as it does to
an HTTP one, so `api.trustProxy` covers both. Another controller needs its own annotation in
`ingress.otlpGrpc.annotations` in place of that one.

The pods run as user 1000 without extra rights, with the seccomp profile `RuntimeDefault` and a
read-only root file system, so they fit a namespace that enforces the `restricted` Pod Security
Standard. They write only to `emptyDir` volumes: `/tmp`, and for the dashboard the two caches of
Next.js. `podSecurityContext` and `securityContext` change that for every component, the migration
job included. Where the platform chooses the user, as OpenShift does, set
`podSecurityContext.runAsUser` and `podSecurityContext.fsGroup` to `null`.

`api`, `worker` and `web` get no token of their service account, because Flakemetry does not call the
Kubernetes API. An IAM role on the service account works without it. A sidecar that logs in with
that token, such as the one Vault injects, needs `serviceAccount.automount: true`.

A drain of a node takes one pod of each component at a time. The chart has a PodDisruptionBudget for
`api`, `worker` and `web`, each rendered only when at least two replicas are guaranteed, so a
component with one replica never blocks a drain. Change it in `<component>.podDisruptionBudget`.
`nodeSelector`, `tolerations`, `affinity` and `topologySpreadConstraints` under `api`, `worker` and
`web` decide where the pods run. The first three also exist under `migrate`, because the migration
job has to find a node before the pods do. To keep the replicas of the api in different zones:

```yaml
api:
  topologySpreadConstraints:
    - maxSkew: 1
      topologyKey: topology.kubernetes.io/zone
      whenUnsatisfiable: ScheduleAnyway
```

A constraint without a `labelSelector` counts the pods of its own component.

### 4. Install

```bash
helm upgrade --install flakemetry deploy/helm/flakemetry \
  -n flakemetry --create-namespace \
  -f my-values.yaml
```

Migrations run automatically as a pre-install hook before the app pods start. When the
release is ready, the dashboard is on your `ingress.web.host` and the ingest API on
`ingress.api.host`. Create a project and its ingest token in the dashboard, point your
reporters at the ingest host, and runs start flowing.

## What scales, and how

`api`, `worker` and `web` are stateless and ship with CPU-target HorizontalPodAutoscalers, so
ingestion, processing and the dashboard scale independently with load. The durable Postgres
queue lets the worker fleet lag under a spike and catch up without dropping data. See
[`RUNBOOK.md`](RUNBOOK.md) for scaling guidance and SLOs.

## Watching it

Set `selfTelemetry.otlpEndpoint` to your OpenTelemetry Collector and the api and worker
export their own metrics. [`observability/`](observability) has the alert rules for the SLOs
in [`RUNBOOK.md`](RUNBOOK.md) and a Grafana dashboard to load into your Prometheus and
Grafana.
