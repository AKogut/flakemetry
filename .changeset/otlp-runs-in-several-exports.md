---
'@flakemetry/api': minor
'@flakemetry/worker': minor
'@flakemetry/web': patch
---

A run that an OpenTelemetry SDK exports in several requests is stored whole. `POST /v1/traces` used to treat each request as a run: one without the `test.run` span was refused with `400`, and the one carrying it was stored with only its own cases. The API now holds spans by project and trace id, answers each export with `200`, and drops a span id it already holds, so a retried export adds nothing. The worker assembles a trace into one batch once its `test.run` span has arrived and either it has the spans the run span declares in `flakemetry.trace.span_count` or 15 seconds have passed, and processes it as it would a single export. A span that arrives after that is refused in the OTLP partial success with the reason, and a trace whose run span never arrives is expired 6 hours after its last span. The runs page lists both, beside the batches that failed every retry. `FLAKEMETRY_OTLP_GRACE_MS` and `FLAKEMETRY_OTLP_EXPIRY_MS` set the two times on the worker, and `FLAKEMETRY_MAX_STAGED_SPANS` bounds the spans the API holds, answering `503` with `Retry-After` past it.
