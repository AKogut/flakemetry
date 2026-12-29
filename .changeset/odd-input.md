---
'@flakemetry/contracts': patch
---

A commit is read in lower case, so a run uploaded with a commit in upper case is found by the summary
and the gate, whichever case they are asked in. A `since` or `until` outside the years 1 to 9999, and a
`flakemetry.trace.span_count` over 2,147,483,647, are refused with the reason.
