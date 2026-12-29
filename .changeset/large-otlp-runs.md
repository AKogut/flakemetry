---
'@flakemetry/contracts': patch
'@flakemetry/sdk': patch
---

An OpenTelemetry run with more than 5,000 tests is no longer refused by the server. It is stored in
parts of one CI run, as the reporters and the CLI already send a large run. `assembleOtlpRun` returns
such a run whole, and the new `splitForStorage` cuts a run into parts that can all be stored.
