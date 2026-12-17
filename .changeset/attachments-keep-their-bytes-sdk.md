---
'@flakemetry/sdk': patch
---

`uploadArtifacts` asks for a separate name for each attachment of an execution, so two with one name, or with names the server stores as one, no longer end up as one file. The first keeps its name, the next ones get a number before the extension, `shot-2.png`. The `name` in the results does not change.

`deliverRun` adds a digest of the results to the key of a sharded run too, so `…-shard1` becomes `…-shard1-<digest>` and two jobs with the same shard number have different keys. The same results still give the same key, a run with no tests keeps the key it had, and `FLAKEMETRY_IDEMPOTENCY_KEY` is used as given.
