---
'@flakemetry/contracts': minor
---

`OTLP_GRPC` names the gRPC method the API serves for OTLP traces, `/opentelemetry.proto.collector.trace.v1.TraceService/Export`, and the port OTLP/gRPC uses by convention, `4317`. The `/v1/traces` entry in `REST_ENDPOINTS` says the same service is served over gRPC, and the API reference describes it.
