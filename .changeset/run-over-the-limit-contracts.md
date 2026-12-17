---
'@flakemetry/contracts': minor
---

`recordedRunSchema` describes a results file: one run of any length, in the shape of an ingest batch. The limits of a batch are exported as `MAX_EXECUTIONS_PER_BATCH`, `MIN_IDEMPOTENCY_KEY_LENGTH`, `MAX_IDEMPOTENCY_KEY_LENGTH` and `MAX_VARIANT_LENGTH`. What the server accepts has not changed.
