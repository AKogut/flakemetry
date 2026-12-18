---
'@flakemetry/web': patch
'@flakemetry/api': patch
---

Screenshots and badge previews load in the dashboard. Before, the browser refused every image from an address without https, so on the stack from the quickstart a trace showed broken screenshots. Now the dashboard allows the addresses of the store and the API it is configured with. It reads `FLAKEMETRY_S3_PUBLIC_ENDPOINT`, or `FLAKEMETRY_S3_ENDPOINT` when that is not set, and `FLAKEMETRY_PUBLIC_API_URL` when it starts.

Badge previews did not load with https either, because the API told browsers to show a badge only on its own address. A badge can now be shown on any site.

The badge snippet links to `FLAKEMETRY_DASHBOARD_URL`, and to `AUTH_URL` when that is not set. Before, it linked to the API unless the API was on port 4000. Snippets already in a README keep the old link, so copy them again. Invitation links use the same address. Before, an invitation from a dashboard on plain http, such as `http://192.168.1.5:3000`, started with https and did not open.

In a compose file of your own, pass `FLAKEMETRY_DASHBOARD_URL` to the `web` service too.
