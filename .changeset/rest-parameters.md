---
'@flakemetry/api': patch
'@flakemetry/contracts': patch
---

The read API takes each query parameter by the type that its contract gives it. Before, every value that looked like a number or like `true` was turned into one first, so `?branch=2024` and `?owner=true` got `400`, and `?since=2024` meant two seconds after the start of 1970. `since` and `until` take ISO timestamps, as documented; milliseconds no longer work. A parameter that is given twice gets `400` instead of `500`.

An id of a run, a test or an execution that is not a UUID gets `404`. Before, it got `500`, or `400` for a test.

Every `429` has a `Retry-After` header. Before, the read API, the tRPC API and the badges left it out.

`/openapi.json` and the API reference list the parameters of each endpoint with their types. `@flakemetry/contracts` exports `restParameters`, which both are made from.
