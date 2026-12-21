---
'@flakemetry/core': patch
'@flakemetry/queries': patch
'@flakemetry/worker': patch
---

A run with a very long branch or CI run id is stored. Before, the API answered `202`, the database could not index the text, and the run was lost after five attempts. Now a branch or a CI run id of more than 1,000 bytes is stored cut, with `…` and eight characters that tell it from others with the same start, as the name of a test is. The shards of the run stay together, and the filter by branch, the summary of a commit and the gate find it by the whole text.

An error with one word of several thousand letters, or with several megabytes of hexadecimal digits, is grouped with similar errors like any other. Before, its run had no error groups, analysis and alerts.
