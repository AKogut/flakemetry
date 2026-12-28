---
'@flakemetry/queries': patch
'@flakemetry/worker': patch
---

Merging two tests, splitting one or undoing a merge works while a worker stores a long run with the same tests. Such a change gave up after 5 seconds and showed an error page. Now it waits for the worker. A move of the test that the worker recorded in the meantime is kept. It was lost before, so the next run could make a new test of it.

Two workers that meet the same new error at the same moment both finish. One of the two jobs failed and was tried again, and an empty error cluster was left behind.

A test with a very long name or suite gets its tracker issue. The title was longer than GitHub and GitLab accept, so the issue was refused every hour, and 20 such tests kept all others of the project from getting theirs. The title is now cut to 255 characters and keeps the parameters.
