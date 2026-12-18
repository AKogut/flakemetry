---
'@flakemetry/api': patch
---

Notifications and tracker issues link to the dashboard out of the box. The Helm chart passes `auth.url` to the worker and the dashboard, and `deploy/compose` passes `WEB_DOMAIN`. Before, the messages had no link until `FLAKEMETRY_DASHBOARD_URL` was set by hand.

With the Helm chart, the Badges page prints the address of the api from `ingress.api.host`. Before, it printed `http://localhost:4000`. The new values `publicUrls.dashboard` and `publicUrls.api` name other addresses. A variable that you already set through `extraEnv` or `.env` wins.
