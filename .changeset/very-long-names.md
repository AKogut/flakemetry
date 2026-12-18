---
'@flakemetry/core': patch
'@flakemetry/worker': patch
---

A run with a very long test title, suite or file path is stored.

The server accepted such a run and then could not store it, because a database index takes at most about 2,700 bytes. All tests of the run were missing from the dashboard. A name over 1,000 bytes is now stored cut, with `…` and eight characters that tell it from others with the same start. A test is still recognized by its whole name.
