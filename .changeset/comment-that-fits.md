---
'@flakemetry/queries': patch
'@flakemetry/api': patch
---

The pull request comment and the comment of the gate always fit in the 65,536 characters GitHub allows. Before, GitHub refused the comment when some 400 tests failed at once. A comment that is too long now leaves tests out and says how many, and the gate lists new failures first.

The gate says what it found when it does not block. With `strictness: off` it said "Passed" and "no new failures" also when there were some. Now it says "Report only" with the numbers. With `strictness: any` the comment also counts the known flakes it blocks on.
