---
'@flakemetry/core': minor
---

`resolveIdentities` finds renamed tests through the words of their titles, with the same results and much
faster: 5,000 renamed tests in a file of 5,000 long titles take a second instead of a minute. The search
stops at `RENAME_WORK_LIMIT`, or at the new option `renameWorkLimit`. The titles that are left count as
new tests, and the new option `onRenamesSkipped` gets their number.
