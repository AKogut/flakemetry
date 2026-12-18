---
'@flakemetry/notify': patch
'@flakemetry/queries': patch
'@flakemetry/worker': patch
---

The tracker no longer changes issues it did not file.

It knew an issue by its number only. After a project got another repository, the next sweep took the issue with the same number there, put its own text into it, and closed it when the test recovered. The worker now checks that an issue is in the repository of the project, or has the hidden line that names the test. It leaves any other issue alone and files a new one for a test that is still flaky.

An issue that was deleted on GitHub made every sweep fail for its test. The test gets a new issue now.
