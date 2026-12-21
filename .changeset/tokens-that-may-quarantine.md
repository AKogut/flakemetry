---
'@flakemetry/web': patch
---

The Ingest tokens page can make a token with the quarantine scope. `flakemetry quarantine` and `POST /v1/tests/:id/quarantine` ask for one, but the page only offered ingest and read, so nobody could use them. The form says what each scope is for, the list shows the scopes of every token, and a token with nothing ticked is refused instead of quietly getting ingest.
