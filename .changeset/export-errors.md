---
'@flakemetry/api': patch
'@flakemetry/web': patch
---

A failed export no longer stops the API. Before, when the database or the artifact store failed while `GET /v1/export` was being sent, the API process exited and every other request went with it. In the dashboard the same failure left a download that never ended.

Now the connection is closed, so the download fails at once and the archive has no `summary` line. The history on the **Data** page shows the export as `failed` with the reason. An export that the client closed before its end is shown as `failed` too, and the server stops reading the project for it.

Exports that an earlier version lost stay `running` in the history. Nothing says any more how they ended.
