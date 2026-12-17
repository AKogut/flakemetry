# @flakemetry/api

## 0.3.4

### Patch Changes

- dd6d7b2: `POST /v1/artifacts/presign` never gives two artifacts of one request the same object, also when a reporter from before this release asks for one name twice. The answer still has the names as they were asked for. Runs whose idempotency keys differ only past 120 characters, or in characters that are not safe in a path, no longer share a place in the store.
- e4eb87d: A run sent over OTLP keeps the status its `test.run` span carries. `OK` is passed and `ERROR` is failed, whatever the test cases say, so a run that a retry rescued is no longer stored as failed. A run span with no status still takes it from the cases.
- Updated dependencies [dd6d7b2]
- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [e4eb87d]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/sdk@1.3.0
  - @flakemetry/db@0.0.3
  - @flakemetry/plugin-host@0.0.10
  - @flakemetry/queries@0.0.14
  - @flakemetry/storage@0.0.13

## 0.3.3

### Patch Changes

- 4e997e7: `POST /v1/ingest/junit` checks the report before it answers, so a `202` means the worker can store it. What cannot be stored gets `400` with the list of `issues`. A report of more than 5,000 executions is stored in parts of one CI run, as `flakemetry junit` sends it.
- Updated dependencies [5e69149]
- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/sdk@1.2.0
  - @flakemetry/contracts@1.1.0
  - @flakemetry/db@0.0.2
  - @flakemetry/plugin-host@0.0.9
  - @flakemetry/queries@0.0.13
  - @flakemetry/storage@0.0.12

## 0.3.2

### Patch Changes

- @flakemetry/db@0.0.1
  - @flakemetry/queries@0.0.12

## 0.3.1

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/plugin-host@0.0.8
  - @flakemetry/queries@0.0.11
  - @flakemetry/storage@0.0.11

## 0.3.0

### Minor Changes

- bffa17f: `flakemetry flaky --quarantined` asks the server for quarantined tests only, so `--limit` counts quarantined tests instead of cutting the board first and filtering what is left. `flakyBoardInputSchema` takes an optional `quarantinedOnly`, which `/v1/flaky` reads as a query parameter and which wins over `includeQuarantined=false`. Against a server older than this the CLI still filters the page it gets, as before. Each row of the table now ends with the test's id, the one `flakemetry quarantine` takes, and an empty `--quarantined` list says "No quarantined tests.". `--json` output is unchanged.
- 8c32aa8: `GET /v1/token` tells a token which scopes it carries, as `{ scopes }` and nothing else. Any valid token may call it, so it answers `401` or `429` but never `403`, and a token with no stored scopes gets `["ingest"]`, the rule every other route already applies. `REST_ENDPOINTS` lists it as the first `any-token` endpoint, which now reads "any project token, whatever its scopes". `flakemetry doctor` asks it and prints one check per scope instead of guessing from one query: a missing `ingest` or `read` scope is a warning that uploads or queries will be refused, and a missing `quarantine` scope is not a warning, since only `flakemetry quarantine` needs it. A read-only or quarantine-only token is no longer told that uploads will work. Against a server without the endpoint `doctor` falls back to the query it made before, whose warning now says the server cannot tell whether uploads are allowed. A rejected token still exits `1`, and a missing scope still exits `0`.
- 08de3ca: The API serves OTLP over gRPC, `opentelemetry.proto.collector.trace.v1.TraceService/Export`, on its own port when `FLAKEMETRY_OTLP_GRPC_PORT` is set, `4317` by convention, so an OpenTelemetry Collector's `otlp` exporter and an SDK set to `OTEL_EXPORTER_OTLP_PROTOCOL=grpc` can send without an `otlphttp` exporter in between. It is off unless set. An export is decoded by the same protobuf decoder as `application/x-protobuf` on `/v1/traces` and handed to the same code, so a run, whole or split across exports, is stored the same whichever transport carried it. The token comes from `authorization` metadata. The answers are the codes the OTLP specification gives: `UNAUTHENTICATED`, `PERMISSION_DENIED`, `INVALID_ARGUMENT`, `RESOURCE_EXHAUSTED` with `RetryInfo` for the rate limits, `UNAVAILABLE` with `RetryInfo` for backpressure, and a partial success as over HTTP. The per-address limits, read by the same `FLAKEMETRY_TRUST_PROXY` rule from `x-forwarded-for` metadata, and the per-project limit share their counters with HTTP. A message is bounded by the body limit as received and while it inflates. The process shuts both listeners down on `SIGTERM`, letting exports in flight finish.

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/plugin-host@0.0.7
  - @flakemetry/queries@0.0.10
  - @flakemetry/storage@0.0.10

## 0.2.0

### Minor Changes

- 47937b0: A run that an OpenTelemetry SDK exports in several requests is stored whole. `POST /v1/traces` used to treat each request as a run: one without the `test.run` span was refused with `400`, and the one carrying it was stored with only its own cases. The API now holds spans by project and trace id, answers each export with `200`, and drops a span id it already holds, so a retried export adds nothing. The worker assembles a trace into one batch once its `test.run` span has arrived and either it has the spans the run span declares in `flakemetry.trace.span_count` or 15 seconds have passed, and processes it as it would a single export. A span that arrives after that is refused in the OTLP partial success with the reason, and a trace whose run span never arrives is expired 6 hours after its last span. The runs page lists both, beside the batches that failed every retry. `FLAKEMETRY_OTLP_GRACE_MS` and `FLAKEMETRY_OTLP_EXPIRY_MS` set the two times on the worker, and `FLAKEMETRY_MAX_STAGED_SPANS` bounds the spans the API holds, answering `503` with `Retry-After` past it.

### Patch Changes

- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0
  - @flakemetry/plugin-host@0.0.6
  - @flakemetry/queries@0.0.9
  - @flakemetry/storage@0.0.9

## 0.1.0

### Minor Changes

- 9b59216: `POST /v1/traces` takes OTLP/HTTP as binary protobuf (`application/x-protobuf`) as well as JSON, with or without gzip, so the `http/protobuf` default of most OpenTelemetry SDKs and of the collector's `otlphttp` exporter works without changing its encoding. Both encodings map to the same run batch. A protobuf request is answered in protobuf, with a `google.rpc.Status` when it fails. Any other content type gets `415` naming the two it takes, and so does a content encoding other than gzip. A request that carries no spans is answered with success and stores nothing. A gzip body that inflates past the limits is refused with `413`, and one that inflates past the 16 MB ceiling no longer stops the API process.
- 9b5fce1: A run has a page of its own in the dashboard, and `GET /v1/runs/{id}` returns what that page needs. A run carries `ciRunId`, `shardIndex` and `shardTotal`, and `ciRunUrl`, a link to its GitHub Actions run when the project has a GitHub repository. Each execution carries `startedAt`, `hasSpans`, and `setAside`, which is `mass` or `shared` when scoring leaves the failure out of its test's score. A run's `counts` are now the counts the run stored when it was ingested, the same numbers `GET /v1/runs` lists, so the two agree after retention has removed some of its executions. `@flakemetry/core` exports `SET_ASIDE_REASON`, the code and wording of each reason a failure is set aside.

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/plugin-host@0.0.5
  - @flakemetry/queries@0.0.8
  - @flakemetry/storage@0.0.8

## 0.0.7

### Patch Changes

- 5d5715a: A request with a missing or wrong token no longer reaches the database without a limit. An address that has had 100 requests refused with `401` in a minute is refused with `429` and `Retry-After` until that minute is over, before its token is looked up. Every address also has a ceiling of 10,000 requests a minute on the authenticated routes. `/health`, the badges and `/openapi.json` are outside both. `FLAKEMETRY_TRUST_PROXY` tells the API which proxies to believe about the client's address: `deploy/compose` sets it for Caddy and the Helm chart sets it through `api.trustProxy`. A malformed value, including a hop count, stops the API at startup.
- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/plugin-host@0.0.4
  - @flakemetry/queries@0.0.7
  - @flakemetry/storage@0.0.7

## 0.0.6

### Patch Changes

- Updated dependencies [cd650e8]
- Updated dependencies [a39cda2]
- Updated dependencies [52c2efa]
- Updated dependencies [be44ef1]
- Updated dependencies [29227ef]
- Updated dependencies [2621169]
- Updated dependencies [e537939]
- Updated dependencies [3b96511]
- Updated dependencies [d067b41]
- Updated dependencies [8266a7b]
  - @flakemetry/contracts@0.5.0
  - @flakemetry/plugin-host@0.0.3
  - @flakemetry/queries@0.0.6
  - @flakemetry/storage@0.0.6

## 0.0.5

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/plugin-host@0.0.2
  - @flakemetry/queries@0.0.5
  - @flakemetry/storage@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [63cd348]
- Updated dependencies [49cb6b1]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/plugin-host@0.0.1
  - @flakemetry/queries@0.0.4
  - @flakemetry/storage@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/queries@0.0.3
  - @flakemetry/storage@0.0.3

## 0.0.2

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/queries@0.0.2
  - @flakemetry/storage@0.0.2

## 0.0.1

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
  - @flakemetry/queries@0.0.1
