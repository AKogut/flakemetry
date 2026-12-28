---
'@flakemetry/api': patch
---

The alert rules in `deploy/observability` page when no api has reported its metrics for 5 minutes, with the new alert `FlakemetryApiMetricsMissing`. Before, an api that was down altogether opened only the ticket `FlakemetryTelemetryMissing` after 10 minutes, because the error budget has no requests to count then. That ticket is now about the worker only.

`FlakemetryWorkersStalled` pages 15 minutes after the last processed run, as the runbook says. Before, it took about 30.

Load the new `rules/flakemetry.rules.yml` into your Prometheus to get both. The runbook also says how to probe `/health` from outside, for the case that the metrics go down together with the api.
