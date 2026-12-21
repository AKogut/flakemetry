---
'@flakemetry/cli': minor
---

`flakemetry discord` says why a flaky test failed: the error of its first failed try stands next to its name. Before, the message had only the name, and the reason was in the artifacts of the run.

A failed test whose tries failed for different reasons has the first one too, as `first try: …`. The last error, which the message groups by, is often only a result of the first. When there is little room, the errors get shorter before a test is left out.
