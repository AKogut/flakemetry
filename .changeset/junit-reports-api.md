---
'@flakemetry/api': patch
---

`POST /v1/ingest/junit` checks the report before it answers, so a `202` means the worker can store it. What cannot be stored gets `400` with the list of `issues`. A report of more than 5,000 executions is stored in parts of one CI run, as `flakemetry junit` sends it.
