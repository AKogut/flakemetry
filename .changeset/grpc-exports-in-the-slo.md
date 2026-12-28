---
'@flakemetry/api': patch
---

Exports over OTLP/gRPC are in the metric `flakemetry.http.server.duration`, so the ingestion SLOs and their alerts see them. Before, only requests over HTTP were, and an instance that takes its runs over gRPC could refuse every one of them without an alert.

An export counts as a request to `/v1/traces` with the HTTP status its answer stands for, such as `503` for `UNAVAILABLE` and `401` for `UNAUTHENTICATED`, and has the attribute `transport` with the value `grpc`. The rules and the dashboard need no change.
