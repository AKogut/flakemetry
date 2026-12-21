---
'@flakemetry/contracts': minor
'@flakemetry/sdk': patch
'@flakemetry/cli': patch
'@flakemetry/playwright-reporter': patch
'@flakemetry/vitest-reporter': patch
'@flakemetry/jest-reporter': patch
'@flakemetry/wdio-reporter': patch
'@flakemetry/api': patch
'@flakemetry/worker': patch
---

A run whose date cannot be real no longer spoils the lists. Before, a run in the year 1, which some tools write when they do not know the time, had no row in the health of suites, and a run in 2090 stayed the first in the list of runs for good.

- **Reports.** A JUnit or Allure report with a time before the year 2000 or more than one day ahead of now counts as a report without a time, so it is dated by its upload. `flakemetry import` passes such a date over and takes the next one it knows. Real old dates are kept, so old history can still be imported.
- **API.** `POST /v1/ingest` and OTLP answer `400` for such a date, name the field or the span, and say to check the clock. A clock that is a few hours wrong is still accepted. A run that was accepted by an older version is still stored.
- **Reporters.** A run from a device whose clock was not set gets its time from its end or from the moment of the upload, so it is not refused.

`@flakemetry/contracts` has the check as `isRealDate`.
