---
'@flakemetry/api': patch
---

`POST /v1/artifacts/presign` never gives two artifacts of one request the same object, also when a reporter from before this release asks for one name twice. The answer still has the names as they were asked for. Runs whose idempotency keys differ only past 120 characters, or in characters that are not safe in a path, no longer share a place in the store.
