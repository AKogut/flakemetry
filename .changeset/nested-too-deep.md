---
'@flakemetry/contracts': minor
'@flakemetry/api': patch
---

The API refuses what it cannot store. Parameters of a test and attributes of a step with more than 200 levels of objects and arrays inside each other get `400` with the path of the field. Before, they got `500`, or `202` and the run was lost. An OTLP trace id or span id of more than 128 characters gets `400` too, where it was `500` for a run that came in several exports. The limits are listed in the docs, under Usage and limits.
