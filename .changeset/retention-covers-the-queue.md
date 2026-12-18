---
'@flakemetry/worker': patch
---

A processed run no longer stays in the ingestion queue. Before, every report was kept there in full, with its errors and stacks, until the project was deleted. Retention pruned the executions and left this copy, and the table grew by the size of every upload.

Now a job loses its report when it is done, and keeps its key and a digest so the same run sent again is still recognised. A run that failed five times keeps its report for 30 days, or for the project's execution window if that is shorter. The first sweep after the update clears what is there already, in small batches. Postgres reuses the space; `VACUUM FULL ingestion_job` gives it back to the disk.

One project that cannot be swept no longer stops retention for the projects after it. The error is logged with the project's id and the sweep goes on. Executions are pruned before artifacts, so they do not wait for a bucket that is down.
