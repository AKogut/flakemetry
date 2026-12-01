---
'@flakemetry/contracts': minor
---

`OTLP_CONTENT_TYPES` names the two OTLP/HTTP encodings `/v1/traces` takes, JSON and binary protobuf. A REST endpoint can list the other content types its body may come in under `request.alsoAccepts`, and the OpenAPI document and the API reference describe each of them. The `/v1/traces` entry now says it answers `200` with an `ExportTraceServiceResponse`, which it always did, rather than `202`.
