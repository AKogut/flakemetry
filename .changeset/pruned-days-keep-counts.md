---
'@flakemetry/worker': patch
'@flakemetry/web': patch
---

A run on a day whose raw executions are partly pruned adds to the daily statistics of its tests and suites. Before, the worker counted the day again from the executions that were left, so the numbers got smaller. This happened to a run that arrived late, and after every cleanup when `FLAKEMETRY_STORAGE_MAX_EXECUTIONS` was lower than what a project reports in a day.

A run that is reported again is still counted once, also when its executions are already pruned. When the second report leaves out a test, that test no longer counts the run. Runs of one project that are processed at the same time no longer overwrite each other's daily numbers.

The new migration adds one empty column to `daily_test_stats` and `suite_daily`. Days that already lost counts cannot be repaired, because the executions behind them are gone.
