# Public demo

The [public demo](https://akogut.github.io/flakemetry/demo/) runs Flakemetry on the real CI history
of public test suites, its own included. Nothing is seeded, and those repositories need no secret and no
change to how they run, because this job reads what they already upload.

| Suite | Runners | What it reads |
| --- | --- | --- |
| [playwright-ecommerce-framework](https://github.com/AKogut/playwright-ecommerce-framework) | Playwright on three browsers | The batches its reporter writes |
| [restful-booker-api-testing](https://github.com/AKogut/restful-booker-api-testing) | Vitest, hosted and local targets | JUnit reports |
| [mobile-task-manager-automation](https://github.com/AKogut/mobile-task-manager-automation) | Appium, XCUITest, Espresso | For Appium, the batches its WebdriverIO reporter writes, or Allure results on a night without them; `xcresulttool` summaries; JUnit reports |
| [flakemetry](https://github.com/AKogut/flakemetry) | Vitest, and Playwright for the dashboard | From the daily [`dogfood.yml`](../../.github/workflows/dogfood.yml): JUnit reports, and the batch its own reporter writes for the browser tests, steps included |

The Flakemetry project's browser tests are the only ones in it with steps, so the overview lists the
slowest of them, and each of those pages links to its traces.

The Appium jobs write a batch per WebdriverIO worker with
[`@flakemetry/wdio-reporter`](../../packages/wdio-reporter). `collect.mjs` joins the batches of a job
into one run, as one Allure report was, and numbers the attempts of a spec file that WebdriverIO ran
again in a later worker after those of its first worker. Those tests carry their WebdriverIO commands
as a trace. A job without batches, which is every night before the reporter, is read from its Allure
results, and a night already in the history is never read again. Both name a test by its spec file,
suite and title, so a test keeps one history across the switch. A skipped test that never ran and a
failed hook are the exceptions: Allure records the first without its suite and the second without its
file or suite, and the reporter records both in full.

## How it is built

Every night [`demo.yml`](../../.github/workflows/demo.yml) does this on a clean machine:

1. `collect.mjs` adds any new artifacts to the `demo-history` branch, one gzipped batch per run. Artifacts expire and history must not, so that branch is the record.
2. `load.mjs` starts from an empty database and replays all of it through a real API and worker.
3. [`demo-rca.ts`](../../apps/worker/src/demo-rca.ts) puts back the analyses of earlier nights and asks a model about at most ten failures that have none. See [Root-cause analysis](#root-cause-analysis).
4. `snapshot.mjs` crawls the public read-only pages and writes a static site, then fails if a page has a broken link, an address of the app it was read from, a script, a form or anything shaped like a token.
5. The docs site publishes the result under `/demo/`.

Rebuilding from nothing every night means a scoring change reaches all of the history at once.

The Playwright reporter used to record a failure that `test.fail()` expected as a failure, and the
e-commerce suite marks its known `problem_user` defects that way. `load.mjs` reads those runs as
Playwright did and leaves the record as it was written: in a run Playwright passed, every test
ended as it expected, so a test whose last attempt is a failure was expected to fail. That attempt
becomes a pass, or flaky after a retry, without its error, and any attempt before it, which
Playwright retried because it did not end as expected, becomes a failure. A failed run is left as
it is, because a failure in it may be real.

## Root-cause analysis

The worker's own code writes these analyses, so the prompt, the scrubbing of secrets and addresses,
and the evidence it carries are the ones an instance has. Three things differ, because the
database is new every night and the key is paid for:

- An analysis is saved in `analyses.json` on the `demo-history` branch, under its project and the hash of the failure's signature, and put back the next night. A failure is paid for once. When the worker computes signatures differently, the entry moves to the new hash of the failure it was written for.
- Only failures a visitor can see are analysed: the newest failure of each test, which is the one its page opens on. Those shared by the most tests go first, and the projects take turns.
- A failure whose log named no error is skipped, because there is nothing to analyse.

The table on the first page has a row for each event: the tests that failed with the same error in
the same run. It shows the analysis that fits the most of them, and runs take turns, so one bad night
does not fill the table. Every analysed test still has its own page.

The key is the repository secret `DEMO_AI_API_KEY`. Without it the build still works: saved analyses
stay, and nothing new is written. `demo.yml` sets the model and the number of analyses a night, and
the run's summary prints each new one with its tokens. To have a failure analysed again, delete its
entry from `analyses.json`.

## Where older runs come from

Runs from before those suites kept their results were reconstructed once with `backfill.mjs`, from the CI logs of the time.

- A mobile run's status is its job's conclusion in CI. A job that failed is red even if every test it recorded passed, and a cancelled job is recorded as cancelled, with the tests it got through, and is neither red nor green.
- XCUITest and Appium logs name every attempt, so those are real, retries included.
- `restful-booker` and Espresso logs name failures and count the rest. On a green night each test's pass is therefore inferred, which the overview says too.
- A `restful-booker` night takes its test list from the nearest earlier `local` artifact on `main`, including tests skipped locally, and moves to the next artifact if the log contradicts that list. The list is checked against the night's log: tests per file, failed and skipped counts per file, and every test the log names. `backfill.mjs` prints any night that disagrees.
- Durations and error text can be missing.

## Running it yourself

You need Postgres, and the API, worker and web app running.

```bash
export DATABASE_URL=postgresql://flakemetry:flakemetry@localhost:5432/flakemetry?schema=public
pnpm --filter @flakemetry/db exec prisma migrate deploy

git worktree add /tmp/demo-history origin/demo-history
pnpm --filter flakemetry-public-demo collect /tmp/demo-history
pnpm --filter flakemetry-public-demo load /tmp/demo-history /tmp/provisioned.json
pnpm --filter @flakemetry/worker demo-rca --history /tmp/demo-history --limit 0
pnpm --filter flakemetry-public-demo snapshot /tmp/provisioned.json /tmp/site
```

With `--limit 0` the saved analyses are shown and no model is called.

## Checking a change

[`demo-check.yml`](../../.github/workflows/demo-check.yml) builds the same site from a small history
on every pull request that touches what the demo is made of. It replays 73 made-up runs instead of
the real ones, needs no key and publishes nothing.

[`lib/small-history.mjs`](lib/small-history.mjs) describes those runs. They are dated back from the
moment the job starts, so every window has runs on any day. They hold what the checks of
`snapshot.mjs` can get wrong: a test and a file named after the sign-in page, markup in the name of
a test, a suite and a step, and the address of the dashboard in an error. One of the two saved
analyses is under an old hash, so it has to move to the new one.

`check-small-site.mjs` then checks that those names, the analyses and the main pages of each project
are in the site, because a site with nothing in it has nothing to refuse. When a page of the
dashboard changes, its list in [`lib/small-site.mjs`](lib/small-site.mjs) may have to change too.

To run it, start the API, the worker and the dashboard on an empty database as above, then:

```bash
pnpm --filter flakemetry-public-demo small-history /tmp/small-history
pnpm --filter flakemetry-public-demo load /tmp/small-history /tmp/provisioned.json
pnpm --filter @flakemetry/worker demo-rca --history /tmp/small-history --limit 0
pnpm --filter flakemetry-public-demo snapshot /tmp/provisioned.json /tmp/site
pnpm --filter flakemetry-public-demo check-small-site /tmp/site
```

If the dashboard is not on port 3000 or the API not on 4000, set `DEMO_WEB_URL` and
`FLAKEMETRY_ENDPOINT` for all five.
