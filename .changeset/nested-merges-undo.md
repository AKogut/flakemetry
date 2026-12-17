---
'@flakemetry/worker': patch
'@flakemetry/web': patch
---

Merges of merged tests can be undone one by one. Before, after A was merged into B and B into C, undoing the second merge gave B a new id. The first merge could then not be undone, and A stayed inside B. Now an undo gives a test its old id back, so old links to it work again too.

The new migration reconnects the merges that were cut off this way. It changes only those rows. Runs that arrived before version `v2026.12.17.2` may stay with B, because nothing says any more that they were of A.

A test that is split off from another one keeps its parameters. Before, it lost them, and its page showed none.
