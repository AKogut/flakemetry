---
'@flakemetry/db': patch
---

Migrations check the certificate of the database when `DATABASE_URL` has `sslmode=verify-full` or `sslmode=verify-ca`. Before, only the api, the worker and the dashboard did, and the migration accepted any certificate. The Helm chart gives `database.caBundle` to the migration job too.

A database whose certificate the app refuses is now refused by the migration as well, so an upgrade stops there. If that happens, set `database.caBundle`, or `NODE_EXTRA_CA_CERTS` outside Kubernetes, to the CA of the database.
