---
'@flakemetry/contracts': minor
'@flakemetry/api': patch
---

A run sent over OTLP keeps the status its `test.run` span carries. `OK` is passed and `ERROR` is failed, whatever the test cases say, so a run that a retry rescued is no longer stored as failed. A run span with no status still takes it from the cases.
