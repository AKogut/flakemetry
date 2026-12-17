---
'@flakemetry/worker': patch
'@flakemetry/web': patch
---

Merging two tests keeps the quarantine and the plugin signals of the merged one. Before, both were deleted with it, so a test that a person had put in quarantine was out of it after a merge, and its next failure broke the build again.

Now the decision of a person about the merged test holds for the remaining one. When somebody decided about both, the decision about the remaining test stays, and the audit log names the one that was dropped. Plugin signals move to the remaining test unless it already has the same one. Undoing the merge gives each test back what it had.

A quarantine that an earlier merge dropped cannot be found again. Set it once more on the page of the remaining test.
