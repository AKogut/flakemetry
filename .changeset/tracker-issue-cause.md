---
'@flakemetry/worker': patch
---

A tracker issue for a flaky test now carries the root-cause analysis the test page shows for its latest failure, so a repeat failure gets the analysis written for the first failure with the same error. The issue says which failure that was and when, and whether the analysis came from a language model or was taken from a known issue. An open issue that shows no analysis is also updated once one exists, not only when the score moves, so issues filed before this change get theirs on the next sweep.
