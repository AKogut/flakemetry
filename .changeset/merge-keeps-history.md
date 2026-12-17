---
'@flakemetry/worker': patch
'@flakemetry/web': patch
---

Merging two tests, splitting one or undoing a merge keeps the daily history. Before, the history was built again from the runs that are still stored, so every day older than the execution retention window was deleted, for both tests. With the default of 90 days, a merge could remove most of a year of trends.

A merge now adds the days of the two tests together. Undoing it gives both tests the days they had before, and the runs that arrived since go to the test they belong to. A split, and the separation of two tests with the same name that the worker does by itself, divides the days whose runs are still stored and leaves the older ones with the original test. The `restitch` command keeps the history in the same way.

History that is already lost cannot be brought back. A merge made before this version can still be undone: the days it has now stay with the remaining test, and the restored test gets what its stored runs show.

This needs the new migration, which adds two empty columns, allows a third to be empty, and does not rewrite a table. A merge now stores the days that its undo needs, about 6 KB for a year of one test and 12 KB when both tests have a year, until the merge is undone.
