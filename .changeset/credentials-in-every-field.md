---
'@flakemetry/core': patch
'@flakemetry/contracts': patch
---

The type of an error is cleaned of credentials like its message, and `isSecretName` tells whether a
field named so holds one. Parameters that a server cleaned carry the hash of what they were, so
`hashParams` gives the test the same identity as before, and the label of the test ends with the start
of that hash, so two variants that differ only in a hidden value can still be told apart.
