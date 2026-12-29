---
'@flakemetry/cli': patch
---

`flakemetry report` and `flakemetry discord` say that a run did not pass when its results file has a name such as `results-1-4.json` or `results-2026-12-28.json`. Before, such a file was taken for one of a WebdriverIO worker, and a run that failed only because of flaky tests was shown as passed.

`flakemetry report --history` counts earlier runs as they were. Results without a CI run id in files named by date or build number are runs of their own, shards without one are joined, and JUnit files of one run count once however many suites or folders they are in. JUnit files beside reporter files are read, as the guide shows. A run that lies in its own history is not counted, and a test that a suite has twice does not get the results of the other one.

Paths in JUnit XML are taken from the folder the command runs in, and earlier results from another checkout are matched too.
