---
'@flakemetry/core': minor
---

`resolveIdentities` resolves all the tests of a run at once. A known test that is in the run, or that you name in `seenIdentityIds`, is never taken for one that moved, so tests with the same suite and title in different files keep their own identities. When several known tests could be the one that moved, they are paired by file name, and a pair that is not the only one is not made. `resolveIdentity` follows the same rules for a single test: when more than one known test could have moved, it now answers `new` instead of the first one.

`findMoveCandidates` gives the known tests whose move is in question, and `findAliasesOfOtherTests` the aliases of a test that turn out to be tests of their own.
