# OpenTelemetry Test Conventions

The canonical span and attribute model every reporter emits to. The machine-readable source of truth is [`packages/contracts/src/otel.ts`](https://github.com/AKogut/flakemetry/blob/main/packages/contracts/src/otel.ts) (re-exported from `@flakemetry/sdk`); this document is the human-readable spec. Product rationale lives in [ADR-0002](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0002-otel-native-ingestion.md).

Conventions version: `0.1.0`.

## Span hierarchy

```
test.run                 root span — one CI job / suite invocation
 └─ test.case            one execution of one test (retries are separate cases)
     └─ test.step        a step / hook (added in M2)
```

M1 emits `test.run` + `test.case`. `test.step` and network/browser child spans arrive in M2.

## Resource / run attributes

| Key | Example | Meaning |
|---|---|---|
| `service.name` | `flakemetry-reporter` | standard OTel service identity |
| `flakemetry.project` | `acme/web` | project the results belong to |
| `ci.provider` | `github_actions` | CI provider |
| `ci.run_id` | `9000001` | provider run id — correlates parallel shards into one logical run |
| `test.shard.index` | `2` | shard number (1-based), when the run is sharded across parallel jobs |
| `test.shard.total` | `4` | total shard count, when sharded |
| `vcs.commit_sha` | `a1b2c3d` | commit under test — enables the same-sha flake signal |
| `vcs.branch` | `main` | branch |
| `vcs.pr_number` | `42` | pull request, when applicable |
| `flakemetry.trigger` | `push` | run trigger (`push`/`pull_request`/`schedule`/`manual`/`other`) |
| `flakemetry.idempotency_key` | `gh-9000001-1` | one per ingested run; makes re-delivery safe (falls back to the run span trace id). A sharded run sends one key per shard (`-shard<index>`), and jobs of a matrix get a digest of their results appended (`-<digest>`). The server treats a repeated key with different results as a new run |
| `flakemetry.contract_version` | `0.1.0` | conventions/contract version stamp |

## Case span attributes

| Key | Example | Meaning |
|---|---|---|
| `test.identity.fingerprint` | `sha256:…` | stable identity (L1), computed by the reporter |
| `test.suite` | `auth` | grouping |
| `test.title` | `logs in` | display name |
| `test.file_path` | `e2e/auth/login.spec.ts` | source location |
| `test.params` | `{"variant":"webkit"}` | parameters and variant as a JSON object, omitted when absent. Identity is computed from it on the server |
| `test.params_hash` | `9f2c…` | parameterized bucket, omitted when absent |
| `test.status` | `pass \| fail \| skip \| flaky` | verdict |
| `test.attempt` | `2` | retry index (1-based) |
| `test.retry_of` | `0` | index of the attempt this one retries, when applicable |
| `test.duration_ms` | `1834` | wall-clock duration |
| `test.artifacts` | `[{"name":"trace",…}]` | JSON array of artifact refs (screenshot/video/trace), workspace-relative paths |

## Status mapping

| Test status | OTel span status |
|---|---|
| `pass`, `flaky` | `OK` |
| `fail` | `ERROR` (+ exception event carrying type / message / stack) |
| `skip` | `UNSET` |

## Fingerprint (L1)

`sha256(normalized_file_path + ' ' + suite + ' ' + title + ' ' + params_hash)` where the path is workspace-relative, POSIX-separated and lowercased. This is the exact-match layer (L1). The server-side identity engine stitches history on top of it: **L2** re-links a test whose file moved (same suite + title + params), and **L3** re-links a renamed test when — within the same file, suite and params bucket — a prior test's title has a token-Jaccard similarity of at least 0.5 and no other candidate comes within 0.2 of it (`RENAME_CONFIDENCE_THRESHOLD` and `RENAME_AMBIGUITY_MARGIN` in `packages/core/src/identity.ts`); anything less certain is left as a new identity rather than collapsing two tests into one. Parameterized cases stay distinct by `params_hash`.

## OTLP → contracts mapping

Reporters export real OTLP spans via `@opentelemetry/exporter-trace-otlp-http` to `POST /v1/traces` (OTLP/HTTP JSON), and any OpenTelemetry exporter can send the same spans there in either OTLP/HTTP encoding ([Encodings](#encodings)). The API normalizes the span tree into a contract-valid `ingestRunBatch` (`@flakemetry/contracts`) with `otlpToIngestBatch` before enqueueing, so downstream stages stay transport-agnostic. A run arrives in one export request: the `test.run` span together with its `test.case` spans and their children. Field mapping:

| Batch field | Source |
|---|---|
| `resource.*` | run/resource attributes above (read from the OTLP Resource, falling back to `test.run` span attributes) |
| `executions[].{filePath,suite,title,status,attempt,durationMs}` | case span attributes |
| `executions[].retryOfIndex` | `test.retry_of` when present, otherwise reconstructed from attempt ordering per fingerprint |
| `executions[].error` | the case span `exception` event (`exception.type` / `exception.message` / `exception.stacktrace`) |
| `run.status` | `test.run` span status (`ERROR` → `failed`), or any failing case |
| `idempotencyKey` | `flakemetry.idempotency_key`, else the run span trace id |

## Encodings

`POST /v1/traces` takes both encodings of OTLP/HTTP, chosen by `Content-Type`:

| `Content-Type` | Body | Answered in |
|---|---|---|
| `application/json` | an `ExportTraceServiceRequest` in OTLP/JSON | JSON |
| `application/x-protobuf` | an `ExportTraceServiceRequest` in binary protobuf, the `http/protobuf` default of most SDKs and of the collector's `otlphttp` exporter | protobuf |

Either can be sent with `Content-Encoding: gzip`. Any other content type gets `415` with `Accept-Post` naming these two, and any other content encoding gets `415` with `Accept-Encoding: gzip`.

The API decodes protobuf with [protobufjs](https://github.com/protobufjs/protobuf.js) against the official `.proto` files of [opentelemetry-proto](https://github.com/open-telemetry/opentelemetry-proto) 1.11.1, kept in [`apps/api/proto`](https://github.com/AKogut/flakemetry/tree/main/apps/api/proto), and writes the message out as OTLP/JSON before validating it: trace and span ids become lowercase hex, 64-bit integers and timestamps decimal strings, enums their numbers and other bytes base64. `otlpToIngestBatch` is then the one mapping for both encodings, and the same spans sent either way give a byte-identical batch.

Answers follow the [OTLP/HTTP specification](https://opentelemetry.io/docs/specs/otlp/#otlphttp-response), in the encoding of the request:

| Status | When |
|---|---|
| `200` | Accepted, with an empty `ExportTraceServiceResponse`: `{}` in JSON, a zero-length message in protobuf. A request that carries no spans is accepted and stores nothing |
| `400` | A body that does not decode, or spans that do not map, such as a payload without a `test.run` span |
| `401`, `403` | A missing or invalid token, or one without the `ingest` scope |
| `413` | A body over the size limit, 8 MB by default, counted after decompression too |
| `415` | A content type or content encoding it does not take |
| `429` | A rate limit, per project, per address or on failed authentication, with `Retry-After` |
| `503` | Backpressure from a full queue, with `Retry-After` |

A protobuf request that fails is answered with a `google.rpc.Status` carrying the reason in `message`. A JSON request keeps the JSON bodies it has always had. Size limits, authentication, the rate limits and backpressure apply to both encodings in the same order.
