---
'@flakemetry/api': patch
'@flakemetry/worker': patch
---

A run with a NUL character or half of a surrogate pair in it is stored. Tests of binary formats print such characters. Before, Postgres refused the whole run: `/v1/ingest` and `/v1/traces` answered `500`, also to every retry, and the run never arrived. Now each of these characters is stored as `�`, in errors, titles, parameters, attributes and everywhere else in the run.

Runs that were refused before are not on the server. Report them again to have them.
