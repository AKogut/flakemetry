---
'@flakemetry/contracts': minor
'@flakemetry/cli': minor
'@flakemetry/api': minor
---

`GET /v1/token` tells a token which scopes it carries, as `{ scopes }` and nothing else. Any valid token may call it, so it answers `401` or `429` but never `403`, and a token with no stored scopes gets `["ingest"]`, the rule every other route already applies. `REST_ENDPOINTS` lists it as the first `any-token` endpoint, which now reads "any project token, whatever its scopes". `flakemetry doctor` asks it and prints one check per scope instead of guessing from one query: a missing `ingest` or `read` scope is a warning that uploads or queries will be refused, and a missing `quarantine` scope is not a warning, since only `flakemetry quarantine` needs it. A read-only or quarantine-only token is no longer told that uploads will work. Against a server without the endpoint `doctor` falls back to the query it made before, whose warning now says the server cannot tell whether uploads are allowed. A rejected token still exits `1`, and a missing scope still exits `0`.
