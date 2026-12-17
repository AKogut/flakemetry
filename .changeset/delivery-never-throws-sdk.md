---
'@flakemetry/sdk': minor
---

`deliverRun` no longer rejects. A run that breaks the contract, a results file that cannot be written and a buffer directory that cannot be read each end as one line on stderr that says what was not sent and why, and whatever still can be sent is sent. `deliverSafely` and `recordSafely` give the same guard to the work a reporter does before it.

A run of more than 5,000 executions is sent in parts that share one CI run id, with every attempt of a test in the same part. `toIngestBatch` returns the whole run, and `IngestClient.send` cuts it.

One bad field no longer costs the run. An error with no message becomes `test failed`, a test or a step with no title becomes `(no title)`, a commit that is not a SHA counts as missing, and an idempotency key or a variant of the wrong length is fitted to the contract.
