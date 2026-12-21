---
'@flakemetry/sdk': patch
'@flakemetry/cli': patch
'@flakemetry/playwright-reporter': patch
'@flakemetry/vitest-reporter': patch
'@flakemetry/jest-reporter': patch
'@flakemetry/wdio-reporter': patch
---

When the storage refuses a screenshot, a video or a trace, `flakemetry upload` and the reporters say so and name its answer, for example `2 artifact(s) refused by the storage with status 403: SignatureDoesNotMatch`. Before, they said that the files were missing or too large.
