---
'@flakemetry/contracts': minor
---

Describe what every REST endpoint answers. `REST_ENDPOINTS` has the schema of each answer in `answer`, a name in `operationId` and more of the errors, and the schemas of the run summary, the quality gate and the errors are exported. `/openapi.json` is generated from them, so a client generated from it has types for the answers.
