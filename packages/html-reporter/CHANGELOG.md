# @flakemetry/html-reporter

## 0.1.0

### Minor Changes

- 575117f: New package: `@flakemetry/html-reporter`, an interactive HTML report of a test run for Playwright, Vitest and Jest that opens from the disk or from CI artifacts, with no server and no requests to other hosts. It has the failures first and grouped by error, every try of a flaky test with its own error, steps, screenshots and trace, and a map of the run over time. With the `history` option it also shows how each test did in earlier runs. Filters stay in the address, everything works from the keyboard and on a phone, and there is a light and a dark theme. Secrets are removed from names, errors and steps, and a problem with the report never changes the exit code of the tests.

### Patch Changes

- Updated dependencies [575117f]
  - @flakemetry/core@1.5.0
  - @flakemetry/sdk@1.4.3
