---
'@flakemetry/contracts': major
'@flakemetry/core': major
'@flakemetry/sdk': major
'@flakemetry/cli': major
'@flakemetry/playwright-reporter': major
'@flakemetry/vitest-reporter': major
'@flakemetry/jest-reporter': major
'@flakemetry/wdio-reporter': major
---

1.0, with nothing to change on your side: this version makes no breaking change compared with the release before it. Options, environment variables, commands, exports, the Node version (22.15 or later) and the accepted test runner versions are the same.

What changes is the promise. From here a breaking change to a package comes only in a new major version, and so does raising the minimum Node version or no longer accepting a test runner version. A range such as `^1.0.0` therefore takes new features and fixes and nothing that breaks. [Versions and compatibility](https://akogut.github.io/flakemetry/reference/versioning) says what counts as breaking for the packages, `flakemetry.yml`, the REST API, the OTLP conventions and the database.

If your `package.json` has a 0.x range such as `^0.5.1`, change it to `^1.0.0`: a 0.x range never reaches 1.0.
