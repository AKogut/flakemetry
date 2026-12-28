---
'@flakemetry/cli': minor
---

`flakemetry report` reads the result files of one run and writes an interactive HTML report that opens with no server. It merges shards, browsers and suites, reads what the reporters write, JUnit XML and `xcresulttool` JSON, and with `--history` shows how each test did in earlier runs.
