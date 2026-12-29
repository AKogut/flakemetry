---
'@flakemetry/cli': patch
---

`flakemetry report` and `flakemetry discord` read a results file with more than 100,000 tests. Before, they stopped with `Maximum call stack size exceeded`.

When attached files are outside the workspace, `flakemetry report` says how many it did not copy, and the report gives the reason.
