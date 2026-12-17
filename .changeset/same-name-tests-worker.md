---
'@flakemetry/worker': patch
---

Tests with the same suite, title and parameters in different files are separate tests. Before, they were stored as one, so a `renders` that always fails in one file and a `renders` that always passes in another read as one flaky test. A new path is now taken for a move only when the known test is no longer in its old file, in the same run or in any other run of that commit. A file or a folder that really moved keeps its history.

When shards or a run of only some files make a new file look like a move, the first run that shows both files puts it right. The new file gets its own test, with the runs that came through it. Two tests you merged yourself stay merged.

Tests that were already joined separate by themselves: from their next run on each file has its own history. The old runs stay with one of them, and cannot be divided by hand either, because nothing recorded which file they came from. The score of that test recovers as new runs arrive, slowly at first. With twenty mixed runs of two files behind it, a score of 0.80 is 0.70 after 20 clean runs and 0.57 after 100. The old runs stop counting after 500 newer ones, or earlier if you prune executions.

Splitting a test on its page now takes the runs that really came through that stitch, and undoing a merge also gives back the runs that arrived after it. This needs the new migration, which adds one empty column and does not rewrite the table.
