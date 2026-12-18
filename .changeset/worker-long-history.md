---
'@flakemetry/worker': patch
---

A large run over a long history no longer stops the worker. Before, scoring loaded the last 500 executions of every test of the run at once. A run of 5000 tests could need 3 GB, and the chart gives the worker 768 MB. Now it loads them in parts, and the same run takes about 600 MB. The scores are the same.

A run that stops the worker on every attempt goes to the dead letter queue after the fifth. Before, only a run that failed with an error got there, so one that ended the process was handed out again and again and held up the queue. It now shows on the dashboard with the other failed runs, and `flakemetry.worker.jobs_dead_lettered` counts it. That counter starts at zero when the worker starts, so an alert on its increase also sees the first one.

The worker takes one run from the queue at a time. Before, it took five, and each of them lost an attempt when the first one stopped the worker.

Tests with the same name that an earlier version joined are separated over several runs when their history is long. One run moves at most 25,000 days of history, so the first run after an update does not have to hold all of it. Until a test's turn comes it stays joined, as before.
