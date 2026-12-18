---
'@flakemetry/cli': patch
'@flakemetry/api': patch
---

The quality gate and the pull request comment wait for the whole commit. Before, both took the first run they found. When one shard of two was processed and the other was still in the queue, the gate passed with `0 new failure(s)`, also when the second shard had a new failure.

Now `GET /v1/runs/gate` and `GET /v1/runs/summary` say what of the commit is still to come: how many batches are in the queue, which shards of a sharded run have not arrived, and how many batches could not be processed. `flakemetry gate` and the two GitHub Actions ask again while something is to come, up to their `retries`. When something is still missing at the end, the gate is `incomplete` and not `passed`, the comment names what is missing, and the commit status is `pending`.

`flakemetry gate` exits `0` on an incomplete gate, as it does when no run is found, and `1` with `--fail-on-error`. A failure that blocks exits `1` without the rest. A suite without shards waits only for its own results. An older CLI works with the new server as before, and the new CLI takes the first verdict of an older server.

The shards of a run without a CI run id, such as one started on a laptop, are now read together. Before, only the last one counted.

The new migration adds five empty columns and an index to `ingestion_job`. Batches that were in the queue before the upgrade are not counted.
