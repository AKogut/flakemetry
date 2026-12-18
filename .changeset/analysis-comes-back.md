---
'@flakemetry/worker': patch
'@flakemetry/web': patch
---

A failure that got no root-cause analysis the first time gets one when it comes back. Before, only a signature that was new in a run reached the model. When the provider was down, the job ran out of time or the daily budget was spent at that moment, the signature was no longer new the next time and never got an analysis, although the alert about the budget says that analysis is paused until tomorrow. Failures that are new in a run still go first.

The tokens of every answer count against the daily budget. Before, an answer that was not a readable analysis was not recorded, so a model that answered badly could use many times the budget. The usage pages show the same number as the budget. Several workers now share the budget of a project during a run, and only one of them asks about a signature.

An answer that cannot be read is asked for again after one day, then after two, four and seven. After two failed requests in a row a worker leaves the provider alone for a minute, and longer while it stays down, up to an hour.

In the first days after the upgrade more of the budget can be used, because failures that were left without an analysis before are analysed when they come back. The new migration adds three columns to `error_signature` and one empty table.
