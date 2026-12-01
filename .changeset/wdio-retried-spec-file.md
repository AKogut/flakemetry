---
'@flakemetry/wdio-reporter': patch
---

A spec file that `specFileRetries` runs again keeps its worker id, so with `FLAKEMETRY_OUTPUT_FILE` set its batch replaced the file of its first attempt, and the failed attempts that made WebdriverIO retry it were lost. The next batch of a worker now goes to the next free name, `flakemetry-results-0-0-retry1.json`, and no file is overwritten.
