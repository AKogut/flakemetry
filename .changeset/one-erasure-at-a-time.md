---
'@flakemetry/worker': patch
'@flakemetry/queries': patch
---

A project or a workspace is erased by one worker at a time, however long it takes. An erasure that ran for more than fifteen minutes, or waited that long behind others, was started a second time next to the first, by another worker or by the same one. Then the two got in each other's way, and the record could show the wrong number of deleted rows or a failure. Now a worker takes one request at a time and shows every minute that it is still at work.
