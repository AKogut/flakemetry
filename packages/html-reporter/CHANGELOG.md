# @flakemetry/html-reporter

## 0.1.2

### Patch Changes

- d108850: What a test types is left out of the names of its steps and of the call log in an error, because a
  password looks like any other text. The step says where it went instead, as in
  `Fill "[hidden]" getByLabel('Password')`. The names a test gives its own steps stay as they are.
- Updated dependencies [d108850]
- Updated dependencies [d108850]
- Updated dependencies [d7b23f0]
  - @flakemetry/core@1.6.0
  - @flakemetry/contracts@1.6.2
  - @flakemetry/sdk@1.4.5

## 0.1.1

### Patch Changes

- 47ce69b: The report shows the error each test really had. Tests are still in one group when their errors differ only in a number or a quoted value, such as `expected 'free' to be 'pro'` and `expected 'usd' to be 'eur'`, but the group says so and each test shows its own error. The history does the same. The search finds every error the list shows.
  
  A Jest failure keeps its lines, so a diff can be read as a diff and is not shown twice.
  
  A test that was only skipped before says so, a report without tests no longer asks to clear a filter, and a report with more than 100,000 tests opens in Chrome.
- 6cc9e5f: The report no longer mixes up the history of two tests whose names differ only in private data, such as `logs in as admin@shop.com` and `logs in as guest@shop.com`. It says that the earlier results are not counted, and why. Earlier results from Windows are matched with a run on Linux or macOS, and the other way round.
- 34203b5: The Playwright reporter inside this package is the one that leaves the terminal to Playwright. The HTML report already did so, and its output does not change.
- e7ccb12: The README names the Jest config `jest.config.mjs`. The example uses `export default`, which Jest refuses in a `jest.config.js` of a CommonJS package.
- 0c5b5dd: `playwright test --list` leaves everything as it was. Before, it wrote an empty results file or an empty HTML report over the last one, removed the attachments of the report, and sent an empty run to the server. A file that does not load is still recorded.
- Updated dependencies [76c2eb1]
- Updated dependencies [cc29e29]
- Updated dependencies [fe71b95]
- Updated dependencies [ec6cdc7]
  - @flakemetry/core@1.5.1
  - @flakemetry/contracts@1.6.1
  - @flakemetry/sdk@1.4.4

## 0.1.0

### Minor Changes

- 575117f: New package: `@flakemetry/html-reporter`, an interactive HTML report of a test run for Playwright, Vitest and Jest that opens from the disk or from CI artifacts, with no server and no requests to other hosts. It has the failures first and grouped by error, every try of a flaky test with its own error, steps, screenshots and trace, and a map of the run over time. With the `history` option it also shows how each test did in earlier runs. Filters stay in the address, everything works from the keyboard and on a phone, and there is a light and a dark theme. Secrets are removed from names, errors and steps, and a problem with the report never changes the exit code of the tests.

### Patch Changes

- Updated dependencies [575117f]
  - @flakemetry/core@1.5.0
  - @flakemetry/sdk@1.4.3
