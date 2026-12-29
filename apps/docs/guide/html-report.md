# HTML report

`@flakemetry/html-reporter` turns a test run into an interactive report: a folder with an
`index.html` that opens from the disk or from the artifacts of a CI job. It needs no server and no
account, and the page asks nothing from other hosts.

![The report of a run with failed and flaky tests](/html-report.png)

It works beside the [reporters that send runs to Flakemetry](/guide/reporters), or without them.

## From the config of your runner

```bash
npm i -D @flakemetry/html-reporter
```

::: code-group

```ts [Playwright]
import { defineConfig } from '@playwright/test'

export default defineConfig({
  reporter: [['@flakemetry/html-reporter/playwright']],
})
```

```ts [Vitest]
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    reporters: ['default', '@flakemetry/html-reporter/vitest'],
  },
})
```

```js [Jest]
// jest.config.mjs
export default {
  reporters: ['default', '@flakemetry/html-reporter/jest'],
}
```

:::

When the tests end, one line on stderr says the result and where the report is. The exit code of
your tests never changes, also when the report cannot be written.

| Option | Default | Effect |
| --- | --- | --- |
| `outputDir` | `flakemetry-report` | The folder of the report, from the folder of the Playwright config, Vitest's `root` or Jest's `rootDir` |
| `title` | `Test run` | What ran |
| `history` | off | A folder with the results of [earlier runs](#the-history-of-a-test) |
| `artifacts` | `true` | Copy screenshots, videos and traces into the report. Each file can have up to 50 MB, or 5 MB when it is text |

Add the folder of the report to your `.gitignore`. It is written again by every run, and stays as it
is when `playwright test --list` only lists the tests.

## Several files in one report

Shards, several browsers, WebdriverIO and pytest leave more than one file, or have no entry above.
[`flakemetry report`](/guide/cli#flakemetry-report-files) reads the files of one run and writes one
report:

```bash
npx @flakemetry/cli report results/
npx @flakemetry/cli report --suite "Web=results/web" --suite "API=junit.xml" --title "Nightly"
```

It takes the files the Flakemetry reporters write with `FLAKEMETRY_OUTPUT_FILE`, JUnit XML, and the
output of `xcrun xcresulttool get test-results tests`. JUnit XML has no steps and no files, and keeps
one try of a test unless your runner writes the others, so a report made from it shows less. When a
file cannot be read, the report says that results are missing and never that the run passed.

## The history of a test

One run cannot tell a flaky test from a broken one. Give the report earlier runs, and each test shows
how it did in them: how often it failed or was flaky, whether this error is new, and whether it both
passed and failed on one commit. The list can put the least stable tests first.

In the config of a runner, `history` names a folder. The report reads it, adds the results of this
run, and keeps the newest 50:

```ts
reporter: [['@flakemetry/html-reporter/playwright', { history: '.flakemetry-history' }]]
```

Runs of a watch mode are not added. In CI, keep that folder in a cache between the runs. With the CLI, `--history` takes the results of
earlier runs, as many times as you need:

```bash
npx @flakemetry/cli report results/ --history earlier-results/
npx @flakemetry/cli report --suite "Chrome=now/chrome" --suite "Firefox=now/firefox" \
  --history "Chrome=old/chrome" --history "Firefox=old/firefox"
```

When a GitHub Actions job downloads the earlier results, name the event of their runs too, for example
`gh run list --branch main --event schedule`. The branch alone also matches a pull request from a fork
whose branch has that name.

Files with one CI run id count as one run. JUnit XML and the output of `xcresulttool` have no such
id. They belong to the run whose reporter files are in the same folder, or the nearest folder above,
so keep each earlier run in a folder of its own:

```text
earlier-results/
  1041/
    appium/flakemetry-results-0-0.json
    espresso/results.xml
    xcuitest/tests.json
  1042/
    …
```

Without a reporter file beside them, the JUnit files of a folder and of the folders in it are one run.
When a test comes again there, the folder holds several runs, and a new one starts at each repeat.
Files without a date are left out. When one path holds both kinds, a JUnit file that repeats the tests
of the reporter file, or that could belong to several runs, is left out too, and stderr names it.

Shards that ran without a CI run id are one run until a shard comes again. The files of this run are
not counted when they lie among the earlier ones. JUnit XML with whole paths matches too when the
earlier run had its checkout in another folder.

Sometimes nothing says which result belongs to which test. Then the report says so and does not count
it:

- The same tests run in several suites. Name the suite in `--history` too.
- One suite has a test twice, for example from two devices. Give each device a suite of its own.
- The names of two tests differ only in [private data](#what-gets-into-it), such as
  `logs in as admin@shop.com` and `logs in as guest@shop.com`. Write the role in the name instead of the
  address.

These are counts of what happened. The [flaky score](/concepts/flaky-scoring), quarantine and the
history of the whole team need the Flakemetry server.

## In CI

Upload the folder whatever the tests did:

```yaml
- run: npx playwright test

- uses: actions/upload-artifact@v4
  if: ${{ !cancelled() }}
  with:
    name: test-report
    path: flakemetry-report/
```

Unpack the archive and open `index.html`. The page holds its script and style, and its content
policy allows nothing else, so a server that adds a stricter one, as Jenkins does, shows only the
summary.

## Reading it

- **The map** at the top has every try, when it ran and for how long. Failed tries fill the whole
  height of a lane, and choosing one opens it.
- **The list** has the failures first, then the flaky tests. Tests that failed with the same error are
  in one group, and so are errors that differ only in a number or in a quoted value. Each test then
  shows its own. The list can also go by file, by time, or by name.
- **A test** has its tries side by side. Each has its own error, steps, screenshots, video and trace.

The filters, the search, and the open test and try stay in the address, so a copied link shows the
same to someone who has the same report.

| Key | What it does |
| --- | --- |
| `/` | Search tests, files and errors |
| `j` `k` or `↓` `↑` | Next and previous test |
| `]` `[` | Next and previous try |
| `t` | Change the theme |
| `Esc` | Clear the search, or close the test |
| `?` | List the keys |

A report stays quick with thousands of tests. Steps are kept for the failed and flaky tests first:
past 60,000 steps, those of the passed tests are left out, and the test says so.

## What gets into it

Test names, errors and steps come from code that may not be yours, so the page only ever shows them
as text. They also pass the filter the other outputs of Flakemetry use: tokens, passwords, email
addresses, IP addresses and the names of home folders are replaced.

The history folder and the text files next to the report, such as the error context of Playwright, pass
the same filter.

Screenshots, videos and traces are copied as they are. Look at who can open the report, or leave them
out with `artifacts: false`, or `--no-artifacts` in the CLI. The CLI copies only files of the
repository it runs in, or of the current folder when that is not in one. It says how many files it
left outside.
