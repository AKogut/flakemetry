---
'@flakemetry/playwright-reporter': patch
'@flakemetry/html-reporter': patch
---

`playwright test --list` leaves everything as it was. Before, it wrote an empty results file or an empty HTML report over the last one, removed the attachments of the report, and sent an empty run to the server. A file that does not load is still recorded.
