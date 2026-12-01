# @flakemetry/api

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
