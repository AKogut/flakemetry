---
'@flakemetry/contracts': minor
'@flakemetry/cli': minor
'@flakemetry/api': patch
---

Tests from PHPUnit and `node --test` reports are known by the right name, and a PHPUnit failure by its assertion.

- **Paths.** Both tools write absolute paths, so a test was another test on every machine with another folder. `flakemetry junit` and `flakemetry import` now take the folder they run in off the paths. `--root-dir` names another folder, such as the one in a container or on CI. `POST /v1/ingest/junit` cannot know the folder and stores the paths as you send them.
- **Suites of `node --test`.** Older versions of Node, such as 22.22, write `classname="test"` for every case, so tests with one name in different suites shared a history. They now take the names of their suites, joined with dots as newer Node does.
- **Two files of `node --test`.** A test outside any suite that failed in one file and passed in another was read as one test that passed on retry, and the run was stored as passed. They are now two results.
- **PHPUnit messages.** The message was the name of the test, and the stack began with it, so failures with one cause each got a signature of their own. The message is now the assertion, such as `Failed asserting that 1 is identical to 0.`, and the stack begins there too.

Tests stored with an absolute path keep their history: their next run is recognised as the same test in a new place. These start a new one: tests that were stored from several folders, tests with the same suite and name in two files of the same file name, and tests inside a suite of an older Node.
