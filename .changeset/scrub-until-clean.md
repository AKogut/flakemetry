---
'@flakemetry/core': patch
'@flakemetry/cli': patch
'@flakemetry/api': patch
'@flakemetry/worker': patch
---

A basic login is taken out of an error also when the word `basic` stands before it twice, as in `password: basic Basic dXNlcjpwYXNz`. An error that is read back from the database and scrubbed again stays as it is, so it keeps its signature.
