---
'@flakemetry/api': minor
---

`POST /v1/traces` takes OTLP/HTTP as binary protobuf (`application/x-protobuf`) as well as JSON, with or without gzip, so the `http/protobuf` default of most OpenTelemetry SDKs and of the collector's `otlphttp` exporter works without changing its encoding. Both encodings map to the same run batch. A protobuf request is answered in protobuf, with a `google.rpc.Status` when it fails. Any other content type gets `415` naming the two it takes, and so does a content encoding other than gzip. A request that carries no spans is answered with success and stores nothing. A gzip body that inflates past the limits is refused with `413`, and one that inflates past the 16 MB ceiling no longer stops the API process.
