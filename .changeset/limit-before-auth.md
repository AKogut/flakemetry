---
'@flakemetry/api': patch
---

A request with a missing or wrong token no longer reaches the database without a limit. An address that has had 100 requests refused with `401` in a minute is refused with `429` and `Retry-After` until that minute is over, before its token is looked up. Every address also has a ceiling of 10,000 requests a minute on the authenticated routes. `/health`, the badges and `/openapi.json` are outside both. `FLAKEMETRY_TRUST_PROXY` tells the API which proxies to believe about the client's address: `deploy/compose` sets it for Caddy and the Helm chart sets it through `api.trustProxy`. A malformed value, including a hop count, stops the API at startup.
