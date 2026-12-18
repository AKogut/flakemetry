---
'@flakemetry/worker': patch
---

Two workers no longer file the same tracker issue twice. Before, every worker swept every project on its own, so two workers that started together both filed an issue for the same flaky test, and only one of the two was ever updated or closed. Now one worker at a time sweeps a project. A worker that stops after it filed an issue and before it recorded it does not leave a second one behind either: the next sweep finds the issue and goes on with it.

The issue of a test that recovered closes in a large project too. Before, a sweep looked at the 200 tests with the highest scores, and a test that recovered has a low one, so its issue could stay open forever. Now every test with an open issue is looked at. A sweep closes, reopens and files issues before it updates texts, so many updates no longer keep an issue from closing.

A request to GitHub or GitLab is given up after 30 seconds.

Issues that were filed twice before this release stay open. Close the one that the page of the test does not link to by hand.
