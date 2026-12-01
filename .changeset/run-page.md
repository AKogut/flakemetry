---
'@flakemetry/contracts': minor
'@flakemetry/core': minor
'@flakemetry/api': minor
---

A run has a page of its own in the dashboard, and `GET /v1/runs/{id}` returns what that page needs. A run carries `ciRunId`, `shardIndex` and `shardTotal`, and `ciRunUrl`, a link to its GitHub Actions run when the project has a GitHub repository. Each execution carries `startedAt`, `hasSpans`, and `setAside`, which is `mass` or `shared` when scoring leaves the failure out of its test's score. A run's `counts` are now the counts the run stored when it was ingested, the same numbers `GET /v1/runs` lists, so the two agree after retention has removed some of its executions. `@flakemetry/core` exports `SET_ASIDE_REASON`, the code and wording of each reason a failure is set aside.
