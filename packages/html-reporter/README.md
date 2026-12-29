# @flakemetry/html-reporter

An interactive HTML report of a test run, from [Flakemetry](https://github.com/AKogut/flakemetry). It is a folder with an `index.html` that opens from the disk or from the artifacts of a CI job. There is no server, no account, and the page asks nothing from other hosts.

It is made for flaky tests. Every try of a test is there with an error of its own, and with earlier runs at hand the report shows how each test did in them.

![The report of a run with failed and flaky tests](https://akogut.github.io/flakemetry/html-report.png)

## Install

```bash
npm i -D @flakemetry/html-reporter
```

It needs Node 22.15 or later, and works with Playwright 1.44 or later, Vitest 1.6 to 5 and Jest 28 or later.

## Usage

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test'

export default defineConfig({
  reporter: [['@flakemetry/html-reporter/playwright']],
})
```

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    reporters: ['default', '@flakemetry/html-reporter/vitest'],
  },
})
```

```js
// jest.config.mjs
export default {
  reporters: ['default', '@flakemetry/html-reporter/jest'],
}
```

The run ends with one line on stderr that says the result and where the report is:

```text
flakemetry: 2 failed, 1 flaky, 41 passed. Report: flakemetry-report/index.html
```

It never changes the exit code of your tests. When the report cannot be written, that line says why.

For WebdriverIO, pytest, JUnit XML, or a suite split into shards, use [`flakemetry report`](https://akogut.github.io/flakemetry/guide/html-report#several-files-in-one-report) from `@flakemetry/cli`. It reads the result files of a run and writes the same report.

## Options

| Option | Default | Effect |
|---|---|---|
| `outputDir` | `flakemetry-report` | The folder of the report, from the folder of the Playwright config, Vitest's `root` or Jest's `rootDir` |
| `title` | `Test run` | What ran |
| `history` | off | A folder with the results of earlier runs. The report reads it, then adds this run and keeps the newest 50. Runs of a watch mode are not added |
| `artifacts` | `true` | Copy screenshots, videos and traces into the report. Each file can have up to 50 MB, or 5 MB when it is text |

```ts
reporter: [['@flakemetry/html-reporter/playwright', { title: 'Shop', history: '.flakemetry-history' }]]
```

Add `flakemetry-report/` to your `.gitignore`, and the history folder too.

## What the report shows

- **The failures first**, with the tests that failed with the same error, or with one like it, in one group.
- **Every try**, with its error, steps, screenshots, video and trace.
- **A map of the run**: when each try ran, on which lane, and for how long.
- **The history of each test**, when earlier runs are at hand: how often it failed, whether the error is new, and whether it both passed and failed on one commit. It counts what happened and gives no score: for that you need the [Flakemetry server](https://akogut.github.io/flakemetry/guide/introduction).

Filters, the search and the open test stay in the address, so a link shows what you saw. `/` searches, `j` and `k` move through the tests, `[` and `]` through the tries, and `?` lists all the keys.

## What gets into it

Names, errors and steps pass the same filter as the other outputs of Flakemetry: tokens, passwords, email addresses, IP addresses and the names of home folders are replaced. The history folder and copied text files pass it too. Screenshots, videos and traces are copied as they are, so look at who can open the report, or turn `artifacts` off.

## License

MIT © Andrii Kohut
