---
'@flakemetry/sdk': patch
'@flakemetry/playwright-reporter': patch
'@flakemetry/vitest-reporter': patch
'@flakemetry/jest-reporter': patch
'@flakemetry/wdio-reporter': patch
'@flakemetry/cli': patch
---

A run sent over OTLP counts as delivered only when the answer is one an OTLP receiver gives: `{}`, a `partialSuccess`, protobuf or an empty body. Before, any answer with the status 200 counted. With a proxy that redirects to its login page, the reporter said nothing, the run was lost, and the runs kept in `FLAKEMETRY_BUFFER_DIR` were deleted. Now the run is sent as JSON, one line on stderr says why, and a run that could not be sent stays in the directory or is added to it.

A run can be kept in `FLAKEMETRY_BUFFER_DIR` whatever `FLAKEMETRY_IDEMPOTENCY_KEY` holds. Before, a key with a `/`, such as `acme/shop-42`, could not be written to disk. The key itself is sent unchanged, and files from an earlier version are still sent.
