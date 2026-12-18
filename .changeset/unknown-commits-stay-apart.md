---
'@flakemetry/contracts': patch
'@flakemetry/core': patch
'@flakemetry/sdk': patch
'@flakemetry/worker': patch
'@flakemetry/web': patch
---

Runs whose commit is not known are no longer compared with one another as one commit. They are stored with the commit `0000000`, and the score took them all for the same code. A test that was green before a change and red after it looked like a flake: the same twelve runs scored 0.63 without commits and 0.23 with them. Now only the retries inside one such run count as results on one commit.

Two more places made the same mistake. Bisect could say that a test failed on the same commit as its last green run, or name `0000000` as the commit that broke it. Now it leaves these runs out. And a failure that many tests shared was set aside because the test had passed in another run without a commit. Now such a failure counts.

A test gets its new score the next time it runs. `@flakemetry/contracts` has the placeholder as `UNKNOWN_COMMIT`, with `isKnownCommit` to check for it.
