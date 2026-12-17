---
'@flakemetry/worker': patch
'@flakemetry/web': patch
---

Merging two tests keeps their tracker issue. Before, the issue of the merged test was forgotten: it stayed open on GitHub or GitLab, and nothing updated or closed it any more. Now the remaining test takes it over. When both tests have an issue, the one of the remaining test goes on, and the next sync closes the other with a comment that links to it. When only the other issue is open, the open one goes on. Undoing the merge gives each test its own issue back.

Issues that were forgotten by an earlier merge are not found again. Close them by hand.
