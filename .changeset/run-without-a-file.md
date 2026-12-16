---
'@flakemetry/cli': minor
---

`flakemetry run` works without `FLAKEMETRY_OUTPUT_FILE`. It gives the reporter a temporary results file, so a failing suite no longer adds a second run, failed and without tests, and `--endpoint` and `--token` are enough to send the results. It uploads only files the command wrote, so results left by an earlier command are not sent again, and it uploads the file of every WebdriverIO worker.
