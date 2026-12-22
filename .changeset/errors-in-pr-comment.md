---
'@flakemetry/contracts': minor
'@flakemetry/core': minor
---

The comments on a pull request, from the summary and from the quality gate, say why a test failed. A flaky test has the error of its first failed try under its name. A failed test has its last error, and `first try: …` when that one was different.

`GET /v1/runs/summary` and `GET /v1/runs/gate` have the first error in the new field `firstErrorMessage`. `@flakemetry/core` exports what the CLI and the server share for this: `errorHeadline`, `plainErrorText` and `isSameError`.
