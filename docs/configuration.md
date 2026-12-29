# Configuration

Flakemetry reads its configuration in two places, and which one applies depends on the setting.

- **On the server:** thresholds, quarantine, AI, cost, tracker and storage come from the project's **Policy** page and from environment variables on the web and worker services. An environment variable wins over the Policy page, which wins over the default.
- **In the repository:** the CLI and the reporters read `flakemetry.yml` at the repository root.

## What `flakemetry.yml` changes

Two keys take effect from the file: `endpoint`, and `notifications.channels`, which the reporter syncs to the server on each run.

The file's other keys still validate, so a file that worked before keeps working, but they are never sent to the server, and the CLI names them on stderr whenever it reads the file. That is deliberate: a repository file can be changed by anyone who can push, on any branch or in a fork's run, and that must not change scoring and quarantine for the whole project.

## flakemetry.yml

```yaml
endpoint: https://ingest.flakemetry.example.com

notifications:
  channels:
    - kind: slack
      target: https://hooks.slack.com/services/T/B/x
      events: [flaky_detected, suite_regressed]
    - kind: email
      target: alerts@acme.com
```

## Options

| Key | Type | Default | Description |
|---|---|---|---|
| `endpoint` | url | — | Ingestion endpoint |
| `notifications.channels` | array | `[]` | Notification channels declared in code. Each is `{ kind: slack \| discord \| teams \| email, target, events? }` — `target` is a webhook URL (Slack/Discord/Teams) or an address (email), or several with commas between them; `events` filters by type (default: all). Synced to the project on each run and shown in **Settings → Notifications** alongside dashboard-added channels, where they can be tested but not changed. |

### Keys with no effect

These are accepted and validated, and nothing reads them. Each setting lives on the project's **Policy** page, or in an environment variable on the web and worker services.

| Key | What the setting does | Set it instead |
|---|---|---|
| `project` | Project the results belong to | Nowhere: a run belongs to the project its ingest token was created for |
| `flaky.threshold` | Flaky score above which a test becomes a quarantine candidate | **Flaky threshold**, or `FLAKEMETRY_FLAKY_THRESHOLD` |
| `flaky.minSamples` | Minimum executions before a score is trusted | **Minimum samples**, or `FLAKEMETRY_FLAKY_MIN_SAMPLES` |
| `quarantine.enabled` | Allow automatic quarantining of flaky tests | **Auto-quarantine**, or `FLAKEMETRY_QUARANTINE_ENABLED` |
| `quarantine.cooldownRuns` | Clean runs required before automatic un-quarantine | **Quarantine cooldown (runs)**, or `FLAKEMETRY_QUARANTINE_COOLDOWN_RUNS` |
| `ai.rca` | Enable AI root-cause analysis | **AI root-cause analysis**, or `FLAKEMETRY_AI_RCA` |
| `ai.dailyTokenBudget` | Per-project daily LLM token cap, counted per UTC day, unreadable answers included; RCA pauses when it is spent or when the next request needs more than what is left, and `0` turns RCA off | **Daily LLM token budget**, or `FLAKEMETRY_AI_DAILY_TOKEN_BUDGET` |
| `ignore` | Glob patterns of test files excluded from analysis | No equivalent. Every test that reports is analysed |
| `retention.rawDays` | Days raw executions are kept; rollups live longer | **Execution retention (days)**, or `FLAKEMETRY_EXECUTION_RETENTION_DAYS` |

Unknown keys are rejected with an error naming the offending path — typos fail fast instead of being silently ignored.

## Environment variables

| Variable | Overrides |
|---|---|
| `FLAKEMETRY_TOKEN` | Ingest token (never put tokens in the file) |
| `FLAKEMETRY_PROJECT` | `project`, so it has no effect either: a run belongs to the project its ingest token was created for |
| `FLAKEMETRY_ENDPOINT` | `endpoint` |
| `FLAKEMETRY_FLAKY_THRESHOLD` | `flaky.threshold` |
| `FLAKEMETRY_FLAKY_MIN_SAMPLES` | `flaky.minSamples` |
| `FLAKEMETRY_QUARANTINE_ENABLED` | `quarantine.enabled` |
| `FLAKEMETRY_QUARANTINE_COOLDOWN_RUNS` | `quarantine.cooldownRuns` |
| `FLAKEMETRY_AI_RCA` | `ai.rca` |
| `FLAKEMETRY_AI_DAILY_TOKEN_BUDGET` | `ai.dailyTokenBudget` |
| `FLAKEMETRY_CI_MINUTE_COST` | **CI cost per minute** on the Policy page |
| `FLAKEMETRY_DEVELOPER_HOUR_COST` | **Developer cost per hour** on the Policy page |
| `FLAKEMETRY_INVESTIGATION_MINUTES` | **Minutes lost per interruption** on the Policy page |
| `FLAKEMETRY_TRACKER_TOKEN` | Tracker credentials (no default — the feature is off without it) |
| `FLAKEMETRY_TRACKER_GITLAB_URL` | Base URL of a self-managed GitLab (default `https://gitlab.com`) |
| `FLAKEMETRY_TRACKER_ENABLED` | **Open tracker issues for flakes** on the Policy page |
| `FLAKEMETRY_TRACKER_AFTER_DAYS` | **Days flaky before opening an issue** on the Policy page |
| `FLAKEMETRY_TRACKER_RECOVERY_DAYS` | **Days stable before closing it** on the Policy page |
| `FLAKEMETRY_STORAGE_MAX_EXECUTIONS` | Most raw executions a project keeps; the worker removes the oldest beyond it (rollups keep the history). `0` means no cap |
| `FLAKEMETRY_STORAGE_MAX_ARTIFACT_MB` | Most artifact storage a project keeps; the worker deletes the oldest artifacts beyond it. `0` means no cap |
| `FLAKEMETRY_PUBLIC_API_URL` | Base URL of the API as readers of a badge reach it (default `http://localhost:4000`). It is printed in badge snippets, and the dashboard loads its badge previews from it. `deploy/compose` takes it from `API_DOMAIN` and the Helm chart from `ingress.api.host` |

The policy variables above (thresholds, quarantine, AI, cost and tracker) take precedence over
the Policy page and must reach the **web** service as well as the worker. The worker enforces
them, and the dashboard reports the effective value and its source. A value outside what the
Policy page accepts, such as `200k` or a threshold above 1, is ignored, and the next tier
applies. It does not become a number the policy never allows.

### Reporter transport (Playwright, Vitest, Jest, WebdriverIO)

| Variable | Effect |
|---|---|
| `FLAKEMETRY_TRANSPORT` | `otlp` (default) or `json`. One JSON request holds a whole run, so a run over 8 MB goes as several OTLP exports with either value |
| `FLAKEMETRY_REQUEST_TIMEOUT_MS` | How long one request may go without an answer, in milliseconds (default `30000`). Each whole megabyte a request uploads adds a second. A server that does not answer in time is not asked again for the same kind of work, so one that never answers costs at most two timeouts. Anything but a positive number is ignored |
| `FLAKEMETRY_DELIVERY_BUDGET_MS` | How long the whole delivery may take after the tests end, in milliseconds (default `300000`). Artifacts, CODEOWNERS, notification routing and buffered runs may use half of it, so there is always time left for the run. What does not fit is skipped, with one line on stderr, and the run is buffered when `FLAKEMETRY_BUFFER_DIR` is set. Anything but a positive number is ignored |
| `FLAKEMETRY_BUFFER_DIR` | Directory to buffer runs to when delivery fails; replayed on the next run |
| `FLAKEMETRY_SAMPLE_RATE` | Fraction (0–1) of **passing** runs to deliver; runs containing a failure or flake are always delivered |
| `FLAKEMETRY_COMPRESSION` | `gzip` to compress OTLP export (the ingestion API decompresses gzip request bodies, and counts their size unpacked) |
| `FLAKEMETRY_COMMIT_SHA` | Commit the run belongs to, when CI detection cannot find it — a run without one lands on `0000000`. The scorer then compares only the retries inside that run, and bisect leaves the run out. It has to be a SHA of 7 to 40 hexadecimal characters: anything else, such as a tag, counts as missing, and the reporter says so on stderr |
| `FLAKEMETRY_BRANCH` | Branch the run belongs to, same case; the fallback is `local` |
| `FLAKEMETRY_SHARD_INDEX` / `FLAKEMETRY_SHARD_TOTAL` | Shard position (1-based) when a suite is split in a way the reporter cannot see. Playwright, Vitest, Jest and WebdriverIO `--shard` are read automatically and take precedence. Both variables are needed; a total of 1 is treated as unsharded |
| `FLAKEMETRY_CODEOWNERS_FILE` | Explicit path to a CODEOWNERS file to sync; otherwise the reporter looks for `CODEOWNERS`, `.github/CODEOWNERS`, or `docs/CODEOWNERS` walking up from the test root |
| `FLAKEMETRY_VARIANT` | The browser, platform or target this run covers, such as `ios` or `live`. Each variant keeps its own identity and history. Combined with the project (Playwright, Vitest, Jest) or the capability (WebdriverIO) when the reporter records one |
| `FLAKEMETRY_IDEMPOTENCY_KEY` | Explicit idempotency key for the run; makes re-delivery safe. It is used as given when it has 8 to 128 characters, and otherwise gets a digest that brings it within them, while a different batch under the same key is still stored as its own run. A run [too large to be stored as one](https://akogut.github.io/flakemetry/guide/reporters#large-runs) is sent in parts, with `-part<number>` after the key. Give each job of one CI run its own, because attachments are stored under the key. By default it is built from the CI provider, the run id and the attempt, then the shard and the variant if there are any, and the JavaScript reporters end it with a digest of the results, so jobs with different results never write over each other and the same results sent twice are stored once. Outside CI each run gets a random one |

The reporter also syncs the repo's CODEOWNERS to the project on each run, so the flaky board and per-owner filters attribute each test to its owning team or user. The [syntax](https://akogut.github.io/flakemetry/guide/team#code-owners) is that of GitHub, and GitLab sections work too.

### Database, for every service

| Variable | Effect |
|---|---|
| `DATABASE_URL` | The Postgres connection, `postgresql://user:password@host:5432/flakemetry?schema=public`. The API, the worker, the dashboard and the migrations all need it, and it has no default. Without `schema` it uses the schema `public`. The compose files build it from `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB`, and the Helm chart takes it from `database.url` or the key `database-url` of `existingSecret` |

### Dashboard

| Variable | Effect |
|---|---|
| `AUTH_SECRET` | Protects the cookies of the sign-in. Required, no default: without it nobody can sign in. Generate one with `openssl rand -base64 32`. The Helm chart takes it from `auth.secret` or the key `auth-secret` of `existingSecret` |
| `AUTH_URL` | The address people open the dashboard at, such as `https://flakemetry.example.com`. Sign-in callbacks and, without `FLAKEMETRY_DASHBOARD_URL`, badge and invitation links use it. With an `https://` address the sign-in cookies belong to that host alone and no other host of the domain can set them, so set it in production. Unset, the callbacks and links follow the host of the request. Leave it out rather than empty, because an empty value also turns `AUTH_TRUST_HOST` off. `docker-compose.yml` defaults to `http://localhost:3000`, `deploy/compose` takes it from `WEB_DOMAIN` and the Helm chart from `auth.url` |
| `AUTH_TRUST_HOST` | `true` lets sign-in follow the host and the `X-Forwarded-Host` of the request when `AUTH_URL` is unset. Setting `AUTH_URL` has the same effect. With neither, sign-in is refused with `UntrustedHost`. Any value counts as `true`, also `false`, so leave the variable out to turn it off. The compose files and the Helm chart set it to `true` |
| `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET` | The GitHub OAuth app people sign in with. Its callback URL is `<AUTH_URL>/api/auth/callback/github`. No default: without them the GitHub button leads to an error page of GitHub. `deploy/compose` does not start without them |
| `AUTH_OIDC_ISSUER` | Issuer URL of an OpenID Connect provider, `https://`, or `http://` for `localhost`. Its callback URL is `<AUTH_URL>/api/auth/callback/oidc`. See [single sign-on](https://akogut.github.io/flakemetry/guide/team#single-sign-on) |
| `AUTH_OIDC_ID` / `AUTH_OIDC_SECRET` | The client registered with that provider. The button is shown only when the issuer, the id and the secret are all set |
| `AUTH_OIDC_NAME` | Label of the button (default `SSO`) |
| `PORT` / `HOSTNAME` | Port and address the dashboard listens on (default `3000` on `0.0.0.0`) |

The Helm chart has no values of its own for the `AUTH_OIDC_*` variables. Set them in `web.extraEnv`,
the secret with a `valueFrom.secretKeyRef`.

### Ingestion API service

| Variable | Effect |
|---|---|
| `PORT` / `HOST` | Port and address the API listens on (default `4000` on `0.0.0.0`) |
| `LOG_LEVEL` | Structured (pino) log level (default `info`); `authorization` header is redacted |
| `FLAKEMETRY_MAX_QUEUE_DEPTH` | Backpressure threshold — return `503` once pending jobs reach it. Defaults to `10000`; set `0` to disable |
| `FLAKEMETRY_MAX_STAGED_SPANS` | Backpressure for OpenTelemetry runs that arrive in several exports — return `503` to a `/v1/traces` request that would hold more spans once this many are held for runs not yet assembled. A request that carries a whole run is still taken. Defaults to `2000000`; set `0` to disable. See [Runs in several exports](https://github.com/AKogut/flakemetry/blob/main/docs/otel-conventions.md#runs-in-several-exports) |
| `FLAKEMETRY_SELF_OTEL_ENDPOINT` | OTLP/HTTP endpoint to export the API's own metrics to, such as `http://otel-collector:4318`; metrics are no-ops when unset. See [`deploy/observability`](https://github.com/AKogut/flakemetry/tree/main/deploy/observability) |
| `OTEL_METRIC_EXPORT_INTERVAL` | How often self-telemetry is exported, in milliseconds (default `30000`) |
| `FLAKEMETRY_OTLP_GRPC_PORT` | The port to serve OTLP over gRPC on, `opentelemetry.proto.collector.trace.v1.TraceService/Export`, beside HTTP on `PORT` and on the same `HOST`. `4317` is the port OTLP/gRPC uses by convention and the one exporters default to. Unset or empty, the default, the API takes OTLP over HTTP only. Anything but a port from 1 to 65535 stops the API at startup. The listener is plaintext HTTP/2, like the HTTP port; put TLS in front of it the same way. See [Transports](https://github.com/AKogut/flakemetry/blob/main/docs/otel-conventions.md#transports) |
| `FLAKEMETRY_TRUST_PROXY` | Which peers the API believes when they name the client in `X-Forwarded-For`. Unset or `false`, the default, uses the address of the connection itself. `true` believes every peer. Otherwise a comma-separated list of addresses and CIDRs, such as `10.0.0.5` or `172.16.0.0/12`, which may also use the names `loopback`, `linklocal` and `uniquelocal` (every private range). A hop count such as `1` is refused: Fastify no longer honours one, since a client that can reach the API directly could then choose its own address. A value that is none of these stops the API at startup. See [Rate limits and the client address](#rate-limits-and-the-client-address) |

### Rate limits and the client address

The API applies three limits, each a fixed window, and answers `429` with `Retry-After` when one is exceeded. Over gRPC the answer is `RESOURCE_EXHAUSTED` with a `RetryInfo` that carries the same delay, and an export counts toward every limit as one request does over HTTP. The counters are shared, so an address or a project has one budget whichever transport it uses.

| Limit | Counted per | Default | Counts |
|---|---|---|---|
| Per project | Project the token belongs to | 600 a minute | Every authenticated request |
| Failed authentication | Client address | 100 a minute | Requests answered `401`: a missing, unknown or revoked token |
| Per address | Client address | 10,000 a minute | Every request to an authenticated route |

The failed-authentication limit is checked before the token is looked up. Once an address has had 100 requests refused with `401` in a minute, every request from it is refused with `429`, without touching the database, until the minute that began with its first failure is over. Requests that authenticate never count toward it. Because the check comes before the lookup, it refuses a valid token from that address too, so a job with a wrong token can hold up other jobs behind the same NAT address for up to a minute. A run of the reporter makes a handful of requests, so it takes a couple of dozen failing jobs in one minute to get there. Tokens are 192 random bits, so the limit is not what stops guessing; it stops one address from making the API query the database as fast as it can send.

The per-address limit is a ceiling. A seven-shard run costs about thirty requests, so 10,000 is more than three hundred such runs a minute from one address. `/health`, `/openapi.json` and the badges are outside it. GitHub fetches a README's badges through its image proxy, from a handful of addresses, for every reader of that README, so a limit per address would ration all of them together; badges keep their own limit per badge token instead. The health check and the OpenAPI document never touch the database.

The client address is the address of the connection unless `FLAKEMETRY_TRUST_PROXY` names that connection as a proxy, in which case it is the address the proxy reports. IPv6 addresses are counted per `/64`. The gRPC listener applies the same rule to the `x-forwarded-for` metadata of an export, which is where a proxy that speaks gRPC to the API puts the header: Caddy's `reverse_proxy` sets it for an `h2c://` upstream as it does for HTTP, and ingress-nginx sets it for a `GRPC` backend.

- **Leave it unset** when clients connect to the API directly, as they do in the quickstart.
- **Set it** when a reverse proxy, load balancer or ingress controller is in front, to the addresses that proxy connects from. [`deploy/compose`](https://github.com/AKogut/flakemetry/tree/main/deploy/compose) sets `uniquelocal`, which covers the Docker network Caddy is on. The Helm chart sets `api.trustProxy`, also `uniquelocal` by default, which covers the pod network of most clusters.

If it is wrong, the limits are wrong with it:

- **Unset behind a proxy:** every request seems to come from the proxy. All clients share one address, so one client with a bad token locks every client out for a minute, and the per-address ceiling becomes a ceiling for the whole instance.
- **Set where clients can connect directly, or to a range that includes them:** a client sends its own `X-Forwarded-For`, claims a new address on every request, and never reaches either per-address limit. The logs show whatever address it claimed.

With a list, the API walks `X-Forwarded-For` from the right and takes the first address not in it, so a client can only choose its own address if it is inside a trusted range itself. `true` takes the leftmost address, which is safe only behind a proxy that replaces the header with the address it sees instead of appending to what the client sent. Caddy replaces it by default, and so does ingress-nginx unless `use-forwarded-headers` is on. If something sits in front of that proxy as well, such as a CDN, the proxy has to trust the CDN and so does the API: add the CDN's ranges here.

None of the three limits is read from the environment. They are `buildApp` options: `rateLimit`, `failedAuthLimit` and `addressLimit`, each `{ max, windowMs }`.

Rate-limit and backpressure state are held per API process (in-memory). Running multiple API replicas multiplies the effective limits — each replica counts only its own traffic — so front them with a shared gateway limiter if you need a cluster-wide cap.

### Processing worker

| Variable | Effect |
|---|---|
| `POLL_INTERVAL_MS` | How long a worker that found no job waits before it looks again, in milliseconds (default `1000`) |
| `FLAKEMETRY_SELF_OTEL_ENDPOINT` | OTLP/HTTP endpoint for the worker's own metrics (time to processed, queue wait, throughput, failures, queue depth) |
| `OTEL_METRIC_EXPORT_INTERVAL` | How often self-telemetry is exported, in milliseconds (default `30000`) |
| `FLAKEMETRY_CLUSTER_THRESHOLD` | Jaccard similarity (0–1) above which a new error signature joins an existing cluster (default `0.5`) |
| `FLAKEMETRY_QUEUE_VISIBILITY_MS` | How long a dequeued job stays invisible to other workers before it is redelivered (default `300000`). A worker takes one job at a time, goes round the projects that have some, and renews the job's lease every third of this time, for up to twelve leases. So a run that takes longer stays with its worker, and the run of a worker that stopped is taken over after this time. AI root-cause analysis inside a job stops once four fifths of the lease has passed, so a slow model cannot keep a job past it. Raise it to let a model without a GPU analyse more new failures from one run |
| `FLAKEMETRY_EXECUTION_RETENTION_DAYS` / `FLAKEMETRY_ARTIFACT_RETENTION_DAYS` | Global retention floor for projects with no per-project policy; see [Trend rollups and retention](#trend-rollups-and-retention) |
| `FLAKEMETRY_OTLP_GRACE_MS` | How long after a run's `test.run` span arrives the worker waits for the rest of an OpenTelemetry run sent in several exports before assembling it (default `15000`). The default covers an SDK's own retries, which stop after 10 seconds. Raise it behind an OpenTelemetry Collector to the collector's retry time, five minutes by default; spans that arrive after their run was assembled are refused |
| `FLAKEMETRY_OTLP_EXPIRY_MS` | How long a trace whose `test.run` span has not arrived is held after its last span before it is expired and listed on the runs page (default `21600000`, six hours, the longest a job runs on GitHub's hosted runners). Raise it for CI whose jobs run longer |

The worker emits domain events (`run.processed`, `identity.created`, `identity.moved`, `score.updated`, `flaky.detected`, `quarantine.changed`, `suite.regressed`, `suite.slowed`, `rca.created`, `ai.budget.spent`) after each job commits — the seam downstream stages such as signature clustering, AI RCA, and notifications subscribe to.

### AI root-cause analysis

`ai.rca` turns the feature on; these decide what it talks to. Setting `FLAKEMETRY_AI_RCA=true`
without a provider gets you nothing — the worker has nothing to ask.

| Variable | Effect |
|---|---|
| `FLAKEMETRY_AI_PROVIDER` | `anthropic` (or `claude`), `ollama`, or `openai` for any server that speaks the OpenAI chat completions API: OpenAI itself, vLLM, LM Studio, llama.cpp's `llama-server` and the like. Unset means `anthropic` when a key is set, and no analysis otherwise |
| `FLAKEMETRY_AI_API_KEY` | Provider credentials. For `anthropic`, `ANTHROPIC_API_KEY` is also read, so an existing environment works unchanged. For `openai` it is sent as a bearer token, and a local server that needs none can go without it. `ANTHROPIC_API_KEY` is never sent to an `openai` endpoint |
| `FLAKEMETRY_AI_MODEL` | Model id. `anthropic` and `ollama` have a default. `openai` has none, because only the server knows what it serves, so analysis stays off until this is set |
| `FLAKEMETRY_AI_ENDPOINT` | Base URL. For `ollama`, the Ollama server, `http://127.0.0.1:11434` by default. Left unset, `OLLAMA_HOST` is read the way Ollama reads it, so its own forms work without a scheme: `127.0.0.1:11434`, `ollama:11434`, `:11434` or `0.0.0.0`. An address that means every interface is reached on `127.0.0.1`. For `openai`, the API root including `/v1`, such as `http://localhost:8000/v1` for vLLM or `http://localhost:1234/v1` for LM Studio. It defaults to `https://api.openai.com/v1` |
| `FLAKEMETRY_AI_TIMEOUT_MS` | How long one analysis may take, in milliseconds. RCA is best-effort: an analysis that runs out of time is skipped, the run is processed as usual, and the failure is analysed when it comes back. The default is `120000` for `ollama`, sized for a 7B model on four CPU cores, where an analysis of a demo failure took up to 51 seconds, and `30000` for `anthropic` and `openai`. A local `openai` server without a GPU needs about what Ollama does. Whatever the setting, an analysis also ends when four fifths of the job's lease (`FLAKEMETRY_QUEUE_VISIBILITY_MS`) has passed |
| `FLAKEMETRY_AI_TEMPERATURE` | Sampling temperature for `ollama` and `openai`, from `0` to `2` (default `0`). At `0` the model gives its most likely answer instead of sampling one, so a failure gets the same analysis from one run to the next. Ollama is also sent a fixed seed, which keeps a higher setting repeatable too. Ollama reuses the cached start of earlier prompts, which can still change the wording of an answer now and then. A value that is not a number in that range is ignored. `anthropic` takes no temperature: the Claude API version the SDK uses refuses sampling parameters, and Claude models from 4.7 on sample only at their default, so two analyses of one failure by Claude can differ |

A self-hosted model behind vLLM, for example:

```bash
FLAKEMETRY_AI_PROVIDER=openai
FLAKEMETRY_AI_ENDPOINT=http://vllm:8000/v1
FLAKEMETRY_AI_MODEL=Qwen/Qwen2.5-7B-Instruct
```

Or Ollama on a machine without a GPU:

```bash
FLAKEMETRY_AI_PROVIDER=ollama
FLAKEMETRY_AI_ENDPOINT=http://ollama:11434
FLAKEMETRY_AI_MODEL=qwen2.5:7b
```

On four CPU cores a 7B model takes 25 seconds for a typical analysis and up to about a minute
for a long one, which the default timeout allows for. A run that brings many new failures at
once gets as many analyses as fit in four fifths of the lease, four minutes by default; the
rest are not analysed. Raise `FLAKEMETRY_QUEUE_VISIBILITY_MS` to analyse more of them, or use
a smaller model.

The `openai` provider sends a plain chat completion with `max_tokens` and `temperature`, the
fields these servers share. OpenAI's reasoning models accept only `max_completion_tokens` and
the default temperature, so point it at a model that takes both. Token counts come from the
response's `usage`; a server that reports
none counts as spending nothing against the daily budget.

Spend is bounded by `ai.dailyTokenBudget` per project, and only genuinely new error
signatures reach the model at all; a failure whose signature already has an analysis shows that one.
A long error is cut before it is sent, and a request that needs more tokens than are left of the
budget is not sent. The longest request in English is about 14,000 tokens, and one in another
script can be larger. A failure whose request is larger than the budget of a whole day stays
without an analysis, and its test page says so.

When the budget runs out, the worker emits `ai_budget_spent` — subscribe to it on any
notification channel, including email, and the day analysis stops is a day someone hears
about. The budget is re-checked on every run, so the alert is held to once per project per
UTC day. That dedupe lives in the worker process, so a restart or a second worker replica can
send it once more.

### Notifications

The worker pushes intelligence to Slack, Discord, Microsoft Teams, email and [signed webhooks](https://akogut.github.io/flakemetry/guide/webhooks) of your own. Delivery is best-effort and de-duplicated per channel so a flapping test can't spam a channel, and more than ten events of one kind from a run arrive as one message. Channels come from two places, applied together: **global env channels** (below) and **per-project channels** configured in **Settings → Notifications** (add a Slack, Discord or [Microsoft Teams](https://akogut.github.io/flakemetry/guide/notifications#microsoft-teams) webhook, a signed webhook or an email address with an event filter). Teams has per-project channels only, no global variable. Events: `flaky_detected`, `quarantine_changed`, `rca_ready`, `suite_regressed` (a suite's fail-rate crossing its trailing baseline), `suite_slowed` (a suite's average duration rising well above its trailing baseline), and `ai_budget_spent` (the project's daily AI budget is used up and root-cause analysis has paused). Every event can also be listed under `events` in `flakemetry.yml`. The page shows for each per-project channel [whether the last message arrived](https://akogut.github.io/flakemetry/guide/notifications#does-it-arrive) and can send a test message, for which the worker looks every two seconds.

| Variable | Effect |
|---|---|
| `FLAKEMETRY_SLACK_WEBHOOK` | Global Slack incoming-webhook URL to post to (applies to every project) |
| `FLAKEMETRY_DISCORD_WEBHOOK` | Global Discord webhook URL to post to. `flakemetry discord` reads the same name in CI, where it needs no worker |
| `FLAKEMETRY_EMAIL_TO` | Global recipient address for email notifications (requires `FLAKEMETRY_SMTP_*` below) |
| `FLAKEMETRY_NOTIFY_EVENTS` | Comma-separated event filter for the global channels (default: all) |
| `FLAKEMETRY_DASHBOARD_URL` | Public dashboard base URL. Notifications, badges and invitations link to it. Unset, a notification has no link, and the dashboard uses `AUTH_URL` for badges and invitations. `deploy/compose` takes it from `WEB_DOMAIN` and the Helm chart from `auth.url` |

Email delivery (global recipient and per-project email channels) needs an SMTP relay:

| Variable | Effect |
|---|---|
| `FLAKEMETRY_SMTP_HOST` | SMTP server host — enables email delivery when set together with a from address |
| `FLAKEMETRY_SMTP_FROM` | Envelope/from address for outgoing mail |
| `FLAKEMETRY_SMTP_PORT` | SMTP port (default `587`; `465` implies TLS) |
| `FLAKEMETRY_SMTP_SECURE` | `true` to force an implicit-TLS connection |
| `FLAKEMETRY_SMTP_USER` / `FLAKEMETRY_SMTP_PASS` | SMTP credentials, when the relay requires auth |

### Artifact storage

Screenshots, video, traces, and HAR files are stored in an S3-compatible object store. The reporter requests a presigned upload URL from the API (`POST /v1/artifacts/presign`, ingest-token auth, content-type and size validated) and uploads each file directly to the store; the stored object key is carried on the execution's artifact refs. The dashboard serves them back through short-lived signed download URLs. The pipeline is off until a bucket is configured.

| Variable | Effect |
|---|---|
| `FLAKEMETRY_S3_BUCKET` | Bucket for artifacts. Unset disables the pipeline (`/v1/artifacts/presign` returns `501`) |
| `FLAKEMETRY_S3_ENDPOINT` | S3 endpoint the services read and write through. Point at the bundled store for self-host; unset for AWS S3 |
| `FLAKEMETRY_S3_PUBLIC_ENDPOINT` | The same store as CI runners and browsers reach it. Upload and download URLs are signed for this address, so set it when `FLAKEMETRY_S3_ENDPOINT` is a name only the services resolve. Unset signs them for `FLAKEMETRY_S3_ENDPOINT` |
| `FLAKEMETRY_S3_REGION` | Region (default `us-east-1`) |
| `FLAKEMETRY_S3_ACCESS_KEY_ID` / `FLAKEMETRY_S3_SECRET_ACCESS_KEY` | Credentials (fall back to the standard `AWS_*` names) |
| `FLAKEMETRY_S3_FORCE_PATH_STYLE` | `true` for the bundled store; defaults on when an endpoint is set |
| `FLAKEMETRY_ARTIFACT_RETENTION_DAYS` | Worker prunes objects older than this on a periodic sweep, but never sooner than the executions that point at them: a shorter window, or none, is raised to the execution window. With no execution window, artifacts are kept whatever this says |

`docker compose up` wires the bundled store to all of these automatically. It is [Silo](https://github.com/pgsty/silo), the maintained fork of MinIO, and it keeps the `MINIO_*` names of its settings. Nothing has to be set while the reporters and the browser run on the same machine. For any other, set `FLAKEMETRY_S3_PUBLIC_ENDPOINT` to an address of the store that they can reach. The dashboard reads the address when it starts and lets the browser load images from it.

In `deploy/compose` the bundled store answers on `ARTIFACTS_DOMAIN`, and the endpoints follow that name unless you set them. To use S3, R2 or another store there, see [its README](https://github.com/AKogut/flakemetry/blob/main/deploy/compose/README.md#use-another-object-store).

### Trend rollups and retention

Daily aggregates are materialized on ingest — the worker updates `daily_test_stats`, `suite_daily`, and `flaky_trends` with each run, so trend queries read pre-aggregated rows rather than scanning raw executions. Because the rollups are the source of truth for trends, raw executions can be kept on a short horizon while aggregates persist.

| Variable | Effect |
|---|---|
| `FLAKEMETRY_EXECUTION_RETENTION_DAYS` | Global default: worker prunes raw executions older than this on a periodic sweep; rollups are untouched. `0` keeps every execution, and so does an unset variable, except in `deploy/compose`, where unset means 90 |
| `FLAKEMETRY_ARTIFACT_RETENTION_DAYS` | Global default for artifact pruning (also under Artifact storage above). While every execution is kept, every artifact is too |

Retention is resolved **per project**: a project can set its own execution/artifact retention in **Settings → Policy**, which overrides the global env default (blank inherits it). The worker sweeps each project at its own window, and artifact retention is always clamped to at least the execution window so signed refs never outlive their objects. An error in one project is logged with the project's id and does not stop the others.

The ingestion queue keeps a report only until the run is processed, and for 30 days when the run failed five times, or for the execution window if that is shorter. This needs no setting.

A run that is delivered again is counted once. While the raw executions of a day are all stored, its aggregates are worked out from them. When some are already pruned, a run adds its own results to the aggregates of its day, so a late run or a low `FLAKEMETRY_STORAGE_MAX_EXECUTIONS` never makes them smaller.

Rates are worked out over the tests that ran, so a skipped test counts toward neither passing nor failing. Average durations leave out skipped tests and any run that recorded no duration at all, since every row of such a run reads 0 ms. A 0 ms row beside measured ones is real and stays in. **Most failing tests** rates each test on its first attempt per run, so a retried failure counts once. Hooks are left off the board, because a hook is only reported when it fails, and a test with fewer than three runs ranks below those with more.

Each run also keeps its own pass, fail, skip and flaky counts, written when the worker processes it. The runs list reads those, so a run whose raw executions retention has pruned still shows what happened in it; its detail page no longer lists the executions.

### Plugins

Set on **both the API and the worker**. See the [plugins guide](https://akogut.github.io/flakemetry/guide/plugins).

| Variable | Effect |
|---|---|
| `FLAKEMETRY_PLUGINS` | Comma-separated plugin modules: package names, or paths (relative paths resolve from the working directory). A plugin that fails to load stops the service |
| `FLAKEMETRY_PLUGIN_TIMEOUT_MS` | Deadline for each plugin call (default 5000). An analyzer past it is abandoned without failing the run; a parser past it gets the request refused |

## Inspecting the resolved configuration

```bash
npx @flakemetry/cli config
npx @flakemetry/cli config --json
```

Prints the config file in use (if any), whether a token is present (redacted), and the values in force, `endpoint` and `notifications`. Keys the file sets that take no effect are named on stderr, or listed under `withoutEffect` with `--json`. `flakemetry doctor` reports them as a warning, which does not change its exit code.
