---
'@flakemetry/contracts': minor
'@flakemetry/cli': minor
'@flakemetry/api': minor
---

`flakemetry flaky` leaves out the tests that never failed and never needed a retry, as the flaky board does. In a new project they were most of the list. `--all` shows them too.

`GET /v1/flaky` has a new parameter for it, `withSignalOnly=true`, which works before `limit`. Without it the answer is the same as before.
