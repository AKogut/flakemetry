# @flakemetry/cli

Command line interface for [Flakemetry](https://github.com/AKogut/flakemetry). It sends test results from any CI provider or a local shell, lists and quarantines flaky tests, posts a report of one run to Discord, and checks the setup.

## Install

```bash
pnpm add -D @flakemetry/cli
```

Run it with `npx @flakemetry/cli <command>`. The commands read `FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` from the environment, and those that take `--endpoint` and `--token` let you override them.

## Sending results

These need a token with the `ingest` scope.

```bash
npx @flakemetry/cli run -- pnpm test                 # run a test command, send its results and artifacts
npx @flakemetry/cli upload flakemetry-results.json   # upload a results file and the artifacts it names
npx @flakemetry/cli junit junit.xml                  # upload a JUnit XML report, for any runner
npx @flakemetry/cli allure allure-results            # upload a directory of Allure results, keeping retries
npx @flakemetry/cli xcresult xcuitest-tests.json     # upload the JSON from xcrun xcresulttool
npx @flakemetry/cli import ./ci-artifacts --dry-run  # seed history from an archive of JUnit XML reports
```

Two promises:

- `flakemetry run` exits with the wrapped command's own code. A failing suite still fails the build, and an upload problem never changes that.
- `flakemetry upload`, `flakemetry junit`, `flakemetry allure` and `flakemetry xcresult` never fail a build over a delivery problem unless you pass `--fail-on-error`.

## Reading and acting

```bash
npx @flakemetry/cli flaky --limit 10                              # list flaky tests, worst first
npx @flakemetry/cli quarantine <testIdentityId> --reason "JIRA-1"  # stop a test failing the build
npx @flakemetry/cli quarantine <testIdentityId> --release         # release it, or --auto to hand it back
npx @flakemetry/cli gate --base main                              # exit 1 when a commit brings a new failure
```

`flakemetry flaky` needs a token with the `read` scope. `flakemetry quarantine` needs one with the `quarantine` scope, which is its own scope on purpose. `flakemetry gate` takes the `ingest` or the `read` scope.

## Reporting to Discord, with no server

```bash
npx @flakemetry/cli report results/ --history earlier-results/
npx @flakemetry/cli discord --suite "Web=results/web" --suite "iOS=results/ios/*.json" --title "Nightly regression"
```

`flakemetry report` reads the files of one run and writes an interactive HTML report that opens with no server: failures grouped by error, every try of a flaky test, and with `--history` how each test did in earlier runs. The [HTML report guide](https://akogut.github.io/flakemetry/guide/html-report) describes it.

`flakemetry discord` reads the files one run left behind (reporter output, JUnit XML or `xcresulttool` JSON) and posts one message: a line per suite, the failed tests grouped by error, and the flaky ones. The webhook comes only from `FLAKEMETRY_DISCORD_WEBHOOK`, and without it the command does nothing. `--dry-run` prints the message instead.

## Checking the setup

```bash
npx @flakemetry/cli doctor   # check the config file, the endpoint and what the token is allowed to do
npx @flakemetry/cli config   # print the configuration in force and where it came from
```

Both redact the token, and both take `--json`.

## More

Every command, its options and its output are in the [CLI guide](https://akogut.github.io/flakemetry/guide/cli). `flakemetry.yml` and the environment variables are in the [configuration reference](https://akogut.github.io/flakemetry/reference/configuration).

## License

MIT © Andrii Kohut
