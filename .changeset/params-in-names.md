---
'@flakemetry/contracts': minor
'@flakemetry/cli': patch
'@flakemetry/api': minor
'@flakemetry/worker': patch
---

The parameters of a test stand next to its title in the pull request comment, the comment of the quality gate, `flakemetry gate`, `flakemetry flaky`, `flakemetry discord`, the messages to chats and the issues of the tracker: `test_login · browser="firefox"`. Only a parameter called `variant` did, so when a parametrised test failed for two values there were two rows that looked the same.

`params` is a new field of a test in `GET /v1/runs/summary`, `/v1/runs/gate`, `/v1/runs/{runId}`, `/v1/tests/{testIdentityId}` and `/v1/flaky`. `variant` stays.
