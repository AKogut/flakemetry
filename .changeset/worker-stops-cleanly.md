---
'@flakemetry/worker': patch
---

A worker that is told to stop takes no new job. Before, it went on to the end of its batch, up to five jobs, and after 15 seconds the one at work was cut off. That job then waited five minutes and lost one of its five attempts. This happened on every rollout during a backlog.

It also waits, within the same 15 seconds, for the notifications that are on their way. Before, a message about a new flaky test could be lost for good when the worker stopped right after the run.
