---
'@flakemetry/contracts': patch
'@flakemetry/sdk': patch
'@flakemetry/playwright-reporter': patch
'@flakemetry/wdio-reporter': patch
'@flakemetry/api': patch
'@flakemetry/worker': patch
---

A retry sent over OTLP points at the attempt it repeats. Before, when tests ran in parallel, it could be stored as a retry of another test, because the server read the place of the attempt in the order the tests started and the reporter counted it in the order they ended.

The reporters now send the place of every test in the run as `test.index`. The server also finds the right attempt for reporters that are already installed and do not send it, so updating the server alone is enough. Links that are already stored wrong stay as they are. No score and no page reads them, only the export does.
