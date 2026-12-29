# OpenTelemetry Test Conventions

The canonical span and attribute model every reporter emits to. The machine-readable source of truth is [`packages/contracts/src/otel.ts`](https://github.com/AKogut/flakemetry/blob/main/packages/contracts/src/otel.ts) (re-exported from `@flakemetry/sdk`); this document is the human-readable spec. Product rationale lives in [ADR-0002](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0002-otel-native-ingestion.md).

Conventions version: `0.1.0`.

## Span hierarchy

```
test.run                 root span — one CI job / suite invocation
 └─ test.case            one execution of one test (retries are separate cases)
     └─ any span         a step, a hook, an HTTP request, a browser action
```

`test.run` and `test.case` are found by name. Every span below a `test.case`, at any depth and with any name, becomes part of that test's trace. The reporters name these spans after the step or the command.

## Resource / run attributes

Required: `flakemetry.project`, `ci.provider`, `vcs.commit_sha`, `vcs.branch` and `flakemetry.trigger`. A run without one of them is refused with `400`. They are read from the resource, and from the `test.run` span where the resource has none.

| Key | Example | Meaning |
|---|---|---|
| `service.name` | `flakemetry-reporter` | standard OTel service identity |
| `flakemetry.project` | `acme/web` | project the results belong to |
| `ci.provider` | `github_actions` | CI provider |
| `ci.run_id` | `9000001` | provider run id — correlates parallel shards, and the parts of a run too large to be stored as one, into one logical run. Outside CI the parts carry the key of the run here |
| `test.shard.index` | `2` | shard number (1-based), when the run is sharded across parallel jobs |
| `test.shard.total` | `4` | total shard count, when sharded |
| `test.variant` | `ios` | the browser, platform or target the whole run covers, when it has one |
| `vcs.commit_sha` | `a1b2c3d` | commit under test — enables the same-sha flake signal. Send `0000000` when it is not known: such runs are never compared as one commit |
| `vcs.branch` | `main` | branch |
| `vcs.pr_number` | `42` | pull request, when applicable |
| `flakemetry.trigger` | `push` | run trigger (`push`/`pull_request`/`schedule`/`manual`/`other`) |
| `flakemetry.idempotency_key` | `gh-9000001-1` | one per ingested run; makes re-delivery safe (falls back to the run span trace id). A sharded run names its shard (`-shard<index>`), the JavaScript reporters end the key of a CI run with a digest of its results (`-<digest>`), so jobs with the same shard number stay apart, and a run over 5,000 executions, 100,000 spans or 24 MB of results sends one key per part (`-part<number>`). The server treats a repeated key with different results as a new run |
| `flakemetry.contract_version` | `0.1.0` | conventions/contract version stamp |

## Run span attributes

| Key | Example | Meaning |
|---|---|---|
| `flakemetry.trace.span_count` | `1601` | how many spans the run's trace holds, the `test.run` span included. Optional. When it is set, the run is assembled as soon as that many have arrived instead of after the grace period ([Runs in several exports](#runs-in-several-exports)). The SDK behind the reporters sets it |

## Case span attributes

Required: `test.identity.fingerprint`, `test.title`, `test.file_path` and `test.status`. A request with a `test.case` that lacks one is refused with `400`.

| Key | Example | Meaning |
|---|---|---|
| `test.identity.fingerprint` | `sha256:…` | groups the attempts of one test inside the run. The identity itself is computed on the server |
| `test.suite` | `auth` | grouping |
| `test.title` | `logs in` | display name |
| `test.file_path` | `e2e/auth/login.spec.ts` | source location |
| `test.params` | `{"variant":"webkit"}` | parameters and variant as a JSON object, omitted when absent. Identity is computed from it on the server |
| `test.params_hash` | `9f2c…` | parameterized bucket, omitted when absent. A key of this name inside `test.params` with a 16-character hash is taken as the hash of the parameters |
| `test.status` | `pass \| fail \| skip \| flaky` | verdict |
| `test.attempt` | `2` | retry index (1-based) |
| `test.index` | `3` | place of this execution in the run, counted from 0 in the order the reporter recorded it. Optional. `test.retry_of` refers to it |
| `test.retry_of` | `0` | `test.index` of the attempt this one repeats, when applicable. The reporters name the first attempt on every retry ([Retries](#retries)) |
| `test.duration_ms` | `1834` | wall-clock duration |
| `test.artifacts` | `[{"name":"trace",…}]` | JSON array of artifact refs (screenshot/video/trace), workspace-relative paths |

## Child span attributes

| Key | Example | Meaning |
|---|---|---|
| `flakemetry.span_kind` | `step \| http \| browser \| other` | what the span is, for the trace view. Optional: without it a span with `http.request.method` or `http.method` counts as `http` |

## Status mapping

| Test status | OTel span status |
|---|---|
| `pass`, `flaky` | `OK` |
| `fail` | `ERROR` (+ exception event carrying type / message / stack) |
| `skip` | `UNSET` |

The `test.run` span carries the verdict of the runner: `OK` when it passed and `ERROR` when it failed. A failure outside any test, such as a file that did not load or a hook that threw, is a `test.case` span with the status `fail`, its error and the title `(failed to load)` or `(error outside the tests)`. Its `test.suite` starts with the file path, so one such file is never taken for another that moved: the L2 match below compares the suite and the title and not the path.

## Fingerprint (L1)

`sha256(normalized_file_path + ' ' + suite + ' ' + title + ' ' + params_hash)` where the path is workspace-relative, POSIX-separated and lowercased. This is the exact-match layer (L1). The server-side identity engine stitches history on top of it: **L2** re-links a test whose file moved (same suite + title + params, and the known test is gone from its old place), and **L3** re-links a renamed test when — within the same file, suite and params bucket — a prior test's title has a token-Jaccard similarity of at least 0.5 and no other candidate comes within 0.2 of it (`RENAME_CONFIDENCE_THRESHOLD` and `RENAME_AMBIGUITY_MARGIN` in `packages/core/src/identity.ts`; a token is a run of Unicode letters, marks and numbers after NFC, or one symbol such as an emoji, and only the `RENAME_CANDIDATE_LIMIT` tests of the bucket seen last are compared); anything less certain is left as a new identity rather than collapsing two tests into one. Parameterized cases stay distinct by `params_hash`.

A known test is not gone, and L2 does not apply, when one of its fingerprints is in the same batch or was reported by another run of the same code. Runs are of the same code when they share `vcs.commit_sha` and neither has the `ci.provider` `local`. Without a known commit (`0000000`, or any other SHA of only zeros), and for local runs, they also have to share `ci.run_id`, `ci.provider` and the branch, as the parts of one large run do. When several known tests or several new paths are left, they are paired by file name, and those without exactly one counterpart become new identities. A move that a later run of the same code proves wrong is taken back: the path gets its own identity with the executions that were matched through it.

## OTLP → contracts mapping

Reporters export real OTLP spans via `@opentelemetry/exporter-trace-otlp-http` to `POST /v1/traces` (OTLP/HTTP JSON), and any OpenTelemetry exporter can send the same spans there in either OTLP/HTTP encoding ([Encodings](#encodings)), or over OTLP/gRPC when the API serves it ([Transports](#transports)). The API normalizes the span tree into a contract-valid `ingestRunBatch` (`@flakemetry/contracts`) with `otlpToIngestBatch` before enqueueing, so downstream stages stay transport-agnostic. A run may arrive in one export or in many, in any order ([Runs in several exports](#runs-in-several-exports)). Field mapping:

| Batch field | Source |
|---|---|
| `resource.*` | run/resource attributes above (read from the OTLP Resource, falling back to `test.run` span attributes) |
| `executions[].{filePath,suite,title,status,attempt,durationMs}` | case span attributes |
| `executions[].retryOfIndex` | `test.retry_of` when present, otherwise the attempt before it with the same fingerprint ([Retries](#retries)) |
| `executions[].error` | the case span `exception` event (`exception.type` / `exception.message` / `exception.stacktrace`) |
| `run.status` | `test.run` span status: `ERROR` → `failed`, `OK` → `passed`, whatever the cases say, so a run that a retry rescued stays passed. With `UNSET` or no status, `failed` when any attempt failed |
| `idempotencyKey` | `flakemetry.idempotency_key`, else the run span trace id |

## Retries

Parallel workers record tests in another order than they start, and a run can arrive in several exports. So a place in a list is not enough to say which attempt a retry repeats, and the server reads the link like this:

- **With `test.index`.** A retry is linked to the case that has the same `test.identity.fingerprint` and the `test.index` its `test.retry_of` names. When that case did not arrive, the retry has no link.
- **With `test.retry_of` alone.** Reporters built on `@flakemetry/sdk` 1.3.0 or older send no `test.index`. The server then takes an earlier attempt with the same fingerprint, failed ones first. When one test ran several times side by side and was retried, the lowest `test.retry_of` goes to the attempt that ended first.
- **With `test.attempt` alone.** A case with an attempt above 1 repeats the one that started before it with the same fingerprint.

A retry is never linked to a case with another fingerprint.

## Runs in several exports

An SDK's batch span processor exports at most 512 spans at a time by default, so a run of any size reaches the API as several requests, and the `test.run` span, which ends last, comes in the final one or in one of several sent at once. The API holds spans by project and trace id until the run is whole, and then maps every span of the trace together, as if it had come in one request ([ADR-0011](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0011-assemble-otlp-runs-from-many-exports.md)):

- **Held.** Every span is kept under the token's project and its trace id. A trace id sent to two projects is two runs. A span id the trace already holds is a duplicate, so a retried export adds nothing.
- **Assembled.** A trace is assembled into one batch when its `test.run` span has arrived and either it holds the `flakemetry.trace.span_count` it declared or 15 seconds have passed since the run span arrived, long enough for an SDK's own retries of the exports before it. The spans are put in the order a batch processor exports them, by end time, start time and span id, so the batch is the same whichever way they were split or ordered on the wire. A request that carries every span its run span declares is enqueued at once without being held.
- **In parts.** A run with more than 5,000 `test.case` spans is stored as several runs of one CI run, with `-part1`, `-part2` and so on at the end of its key. All the attempts of one test stay in the same part, and one test may have at most 5,000 attempts.
- **Late.** A span that arrives after its run was assembled is answered with a partial success that counts it in `rejectedSpans` and says why, and the runs page counts it against the run. A retry of a span the trace already held is still a duplicate for 15 minutes after assembly.
- **Expired.** A trace whose `test.run` span has not arrived 6 hours after its last span is expired: its spans are deleted, it is listed on the runs page with the number of spans it held, and anything sent for it afterwards is refused as late.
- **Limits.** One trace holds at most 100,000 spans, and the API refuses with `503` once 2,000,000 spans are held for runs not yet assembled. Each request keeps its body limit, so a run larger than one body can be sent in several.

The grace and the expiry are `FLAKEMETRY_OTLP_GRACE_MS` and `FLAKEMETRY_OTLP_EXPIRY_MS` on the worker, and the held-span limit is `FLAKEMETRY_MAX_STAGED_SPANS` on the API ([configuration](https://github.com/AKogut/flakemetry/blob/main/docs/configuration.md)).

A span without a trace id or a span id cannot be held, and is refused in the partial success. A `test.case` span without the attributes a test needs, or a `test.run` span whose resource lacks the run attributes, still fails the whole request with `400`, before anything is held. So does a value that cannot be stored, and the answer names the span and the field:

- a `test.case` or `test.run` span longer than 2,147,483,647 ms, about 24.8 days. `test.duration_ms` counts when it is there, not the time of the span
- a `test.case` or `test.run` span that starts before the year 2000 or more than one day ahead of the server's clock. A clock that is a few hours wrong is accepted
- a trace id or a span id longer than 128 characters
- an attribute with more than 200 levels of arrays and maps inside each other
- `test.attempt`, `vcs.pr_number`, `test.shard.index`, `test.shard.total` or `flakemetry.trace.span_count` over 2,147,483,647
- a `flakemetry.contract_version` that is not a version such as `1.0.0`
- a time or an integer that is not a number, in any span

The other spans may be of any length and any date. One with an empty name is stored as `(no name)`.

## Transports

The API takes OTLP over HTTP on `POST /v1/traces`, always, and over gRPC when `FLAKEMETRY_OTLP_GRPC_PORT` gives it a port of its own, `4317` by convention ([configuration](https://github.com/AKogut/flakemetry/blob/main/docs/configuration.md#ingestion-api-service)). Over gRPC it serves `opentelemetry.proto.collector.trace.v1.TraceService/Export`, the method the collector's `otlp` exporter (named `otlp_grpc` since collector 0.144, which keeps `otlp` as an alias) and every SDK's `grpc` exporter call, so `OTEL_EXPORTER_OTLP_PROTOCOL=grpc` works as it is.

Both transports go through one path. A gRPC message is decoded by the same protobuf decoder as an `application/x-protobuf` body, and from there the token, the per-project limit, backpressure, the mapping, the [runs in several exports](#runs-in-several-exports), the whole-run shortcut, idempotency and the queue are the same code. The same spans make a byte-identical batch whichever transport and encoding carried them, and the exports of one run can arrive over both.

The token is read from the `authorization` metadata, `Bearer <token>`, as the HTTP routes read the header. A message may be sent with `gzip` compression, and grpc-js also inflates `deflate`. Its size is bounded as an HTTP body is, 8 MB by default, both as received and after inflating. Answers follow the [OTLP/gRPC specification](https://opentelemetry.io/docs/specs/otlp/#otlpgrpc-response):

| gRPC status | When | HTTP equivalent |
|---|---|---|
| `OK` | Accepted, with an `ExportTraceServiceResponse` whose `partial_success` counts the spans that could not be kept and says why, as over HTTP. A request that carries no spans is accepted and stores nothing | `200` |
| `INVALID_ARGUMENT` | A message that does not decode, or spans that do not map | `400` |
| `UNAUTHENTICATED` | A missing or invalid token | `401` |
| `PERMISSION_DENIED` | A token without the `ingest` scope | `403` |
| `RESOURCE_EXHAUSTED` with `RetryInfo` | A rate limit, per project, per address or on failed authentication, retryable after the delay `RetryInfo` gives | `429` |
| `UNAVAILABLE` with `RetryInfo` | Backpressure from a full queue, or from the limit on spans held for runs not yet assembled. The specification asks for `UNAVAILABLE` to signal backpressure | `503` |
| `RESOURCE_EXHAUSTED` | A message over the size limit, before or after inflating; without `RetryInfo`, so it is not retried | `413` |
| `UNIMPLEMENTED` | A compression other than `gzip`, `deflate` or none | `415` |
| `INTERNAL` | A compressed message that does not inflate, refused by grpc-js before the API reads it; not retried either | `400` |

Every error carries a `google.rpc.Status` in the `grpc-status-details-bin` trailer, the standard place for error details and where the collector reads them, with the `RetryInfo` among its details when the client may retry. The `RetryInfo` is also sent on its own as `google.rpc.retryinfo-bin`, which is where the Python exporter looks for it. The collector waits the longer of its own backoff and that delay before it retries. The JavaScript exporter does not retry a failed gRPC export at all, so a JavaScript SDK behind a busy instance does better over HTTP or through a collector.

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
| `200` | Accepted, with an empty `ExportTraceServiceResponse`: `{}` in JSON, a zero-length message in protobuf. A request without the `test.run` span is accepted and held until the rest of its run arrives. When some spans could not be kept, because they came after their run was assembled, for a trace that expired, without a trace id, or past the limit of one trace, `partialSuccess` counts them in `rejectedSpans` and `errorMessage` says why. A request that carries no spans is accepted and stores nothing |
| `400` | A body that does not decode, or spans that do not map, such as a `test.case` span without its required attributes |
| `401`, `403` | A missing or invalid token, or one without the `ingest` scope |
| `413` | A body over the size limit, 8 MB by default, counted after decompression too |
| `415` | A content type or content encoding it does not take |
| `429` | A rate limit, per project, per address or on failed authentication, with `Retry-After` |
| `503` | Backpressure from a full queue, or from the limit on spans held for runs not yet assembled, with `Retry-After` |

A protobuf request that fails is answered with a `google.rpc.Status` carrying the reason in `message`. A JSON request keeps the JSON bodies it has always had. Size limits, authentication, the rate limits and backpressure apply to both encodings, and to gRPC, in the same order: the per-address limits, the size of the message, decoding, the token, the per-project limit and backpressure, the mapping.
