---
'@flakemetry/contracts': minor
---

A root-cause analysis now outlives the failure it was written for. `executionId` on an RCA report is `null` when retention has pruned that failure, and a repeat failure that shares its error signature still gets the report back from `GET /v1/executions/:executionId/rca`. `KNOWN_ISSUE_MODEL` names the `llmModel` of an explanation taken from a known issue rather than from a language model.
