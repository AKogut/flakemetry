# GitHub Action

The GitHub Action wires Flakemetry into CI: it uploads results, comments a sticky flaky
summary on the PR, and runs a quality gate — each step runs even when tests fail and never
blocks the build unless you ask it to.

## Full workflow

Let the test step write the results file, then upload it. The comment and the gate write to the pull
request, so give the job [the permissions they need](#permissions):

```yaml
- name: Run tests
  run: npx playwright test
  env:
    FLAKEMETRY_OUTPUT_FILE: flakemetry-results.json

- name: Upload to Flakemetry
  if: always()
  uses: AKogut/flakemetry/.github/actions/flakemetry@v1
  with:
    token: ${{ secrets.FLAKEMETRY_TOKEN }}
    endpoint: ${{ secrets.FLAKEMETRY_ENDPOINT }}

- name: Comment flaky summary on the PR
  if: always()
  uses: AKogut/flakemetry/.github/actions/flakemetry-pr-comment@v1
  with:
    token: ${{ secrets.FLAKEMETRY_TOKEN }}
    endpoint: ${{ secrets.FLAKEMETRY_ENDPOINT }}

- name: Quality gate — block only new failures
  if: always()
  uses: AKogut/flakemetry/.github/actions/flakemetry-gate@v1
  with:
    token: ${{ secrets.FLAKEMETRY_TOKEN }}
    endpoint: ${{ secrets.FLAKEMETRY_ENDPOINT }}
    strictness: new
```

The upload sends the results in the file and the screenshots, videos and traces it names, so keep it
in the job that ran the tests, where those files are. A file over 50 MB, one that is gone and one
outside the workspace are left out, and the log says how many. When the server refuses the results,
the log has the status, the error and the first field that is wrong. When the storage refuses a
file, the log has its reason too.

CODEOWNERS and notification routing are
[sent only by the reporter](/guide/reporters#what-a-reporter-sends). To sync them, give the test step
`FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` as well.

::: warning Results from a fork
A results file names the files to send. If a job that holds secrets uploads a results file made by a
pull request from a fork, the pull request chooses which files of that workspace are sent to your
Flakemetry. Hidden files and anything in a
hidden folder are never sent, except from the folders test runners write to: `.playwright`, `.vitest`
and `.vitest-attachments`. Keep other secrets out of that workspace.
:::

## Node.js on the runner

The actions run on the Node.js of the runner, 18 or later. The runners of GitHub have it. In a job
with a `container:` or on a runner of your own it may be missing, for example in an image for pytest.
Add [`actions/setup-node`](https://github.com/actions/setup-node) before the first of them. Without
Node.js the upload and the comment are skipped and the log says so, and with `fail-on-error: 'true'`
the upload fails. The gate fails, because nothing was checked, unless `fail-on-gate` is `false`.

## Inputs

All three actions need `token` and `endpoint`. The rest is optional:

| Input | Action | Default | What it does |
| --- | --- | --- | --- |
| `file` | upload | `flakemetry-results.json` | The results file to send |
| `fail-on-error` | upload | `false` | Fail the step when the upload does not succeed |
| `commit-sha` | comment, gate | the commit the workflow tested, then the head of the pull request | The commit whose run to read |
| `retries` | comment, gate | `10` | How many times to ask, 3 seconds apart, while [results are still to come](#sharded-suites) |
| `github-token` | comment, gate | the job's token | Posts the comment and, for the gate, the commit status |
| `base-branch` | gate | the base of the pull request | The branch to compare with |
| `strictness` | gate | `new` | `new`, `any` or `off`, see [the quality gate](#the-quality-gate) |
| `fail-on-gate` | gate | `true` | `false` posts the verdict and never fails the step |

Each request to Flakemetry has 30 seconds to be answered, and an upload gets a second more for each
megabyte it sends, so a server that never answers does not hold the job.

## Pin a version

`v1` is a tag that moves to each [product release](https://github.com/AKogut/flakemetry/releases), so
fixes reach your workflow without a change in it. To choose when the actions change, name a
release, such as `@v2026.12.16.2`, in place of `@v1`. A full commit sha is the strictest pin, since
a tag can be moved and a commit cannot:

```yaml
uses: AKogut/flakemetry/.github/actions/flakemetry@305f27e94a59a4db8ee383a60295fb72bc5805f9 # v2026.12.16.2
```

Give all three actions the same version.

## The sticky comment

The comment step needs `permissions: pull-requests: write` on the job. It posts one sticky
comment and updates it on every run; it never fails the build.

Under the name of each test stands the first line of its error:

- a flaky test has the error of its first failed try;
- a failed test has its last error, and `first try: …` when that one was different.

When a comment gets close to the 65,536 characters GitHub allows, errors are left out before tests
are. The comment of [the quality gate](#the-quality-gate) shows errors in the same way.

It looks through every comment of the pull request, up to 3,000, and updates only the one that its
own token wrote. When it cannot read the comments, it posts nothing, so a second one never appears.
With another `github-token` it starts a comment of its own, and the earlier one stays as it was.

## Permissions

The comment and the gate use the token of the job. `statuses: write` is for the gate:

```yaml
permissions:
  contents: read
  pull-requests: write
  statuses: write
```

When GitHub refuses, the log has its reason and the permission to add:

```text
flakemetry: skipped — could not post the comment. GitHub answered 403: Resource not accessible by integration. The job needs "permissions: pull-requests: write", and a pull request from a fork gets a read-only token
```

## Pull requests from forks

On `pull_request` from a fork, GitHub passes no secrets to the workflow and gives it a token that can
only read. All three actions then log `skipped — endpoint and token are required`. Nothing is
uploaded, no comment is posted, and there is no `flakemetry/gate` status, so a required
`flakemetry/gate` check holds that pull request. The step does not fail, unless the upload has
`fail-on-error: 'true'`. Pull requests of Dependabot are treated in the same way.

Do not switch the workflow to `pull_request_target` for this. It runs with your secrets, and the
tests of the pull request are code that somebody else wrote.

## The quality gate

The gate compares the PR run against the base branch and distinguishes _new_ failures this
change introduced from tests that already flake on the base. It posts a sticky verdict
comment, sets a `flakemetry/gate` commit status, and fails the step only on new failures
(`strictness: new`) — flip to `any` to block known flakes too, or `off` for report-only. Any other
word fails the step before anything is asked, so that a typo does not pass for a gate. The action
needs `permissions: pull-requests: write` and `statuses: write`. When GitHub refuses the comment or
the status, the log says why, and the verdict still decides whether the step fails.

A comment on GitHub can hold 65,536 characters. When more tests failed than fit, the comment of the
gate lists the new failures first, and both comments say how many tests they leave out.

## Sharded suites

Run the comment and the gate once, in a job of their own after all the shards. `always()` lets the
job run when a shard fails:

```yaml
jobs:
  e2e:
    strategy:
      fail-fast: false
      matrix:
        shard: [1, 2, 3, 4]
    steps:
      # checkout and install, then:
      - run: npx playwright test --shard=${{ matrix.shard }}/4
        env:
          FLAKEMETRY_OUTPUT_FILE: flakemetry-results.json
      - if: always()
        uses: AKogut/flakemetry/.github/actions/flakemetry@v1
        with:
          token: ${{ secrets.FLAKEMETRY_TOKEN }}
          endpoint: ${{ secrets.FLAKEMETRY_ENDPOINT }}

  gate:
    needs: e2e
    if: always()
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
      statuses: write
    steps:
      - uses: AKogut/flakemetry/.github/actions/flakemetry-gate@v1
        with:
          token: ${{ secrets.FLAKEMETRY_TOKEN }}
          endpoint: ${{ secrets.FLAKEMETRY_ENDPOINT }}
```

Both actions wait while results of the commit are in the queue of the server, or while a shard has
not come. They stop after `retries` and say what is missing. The comment then starts with
**Incomplete** and names it, and the gate sets the `flakemetry/gate` status to `pending` instead of
`success`. The step itself does not fail, unless the results that did come already block.

A shard whose job died before the upload never comes, so the status stays `pending` until that job
is run again. When `flakemetry/gate` is a required check, this holds the merge. A batch that the
server could not process is named in the comment as well, but nothing waits for it.

## Which run a pull request gets

On `pull_request`, GitHub tests a merge of the branch into its base, and `GITHUB_SHA` is that merge
commit. The reporters record it, so the comment and the gate look for the run there first, then at
the head commit of the branch. The commit status always goes on the head commit, where the pull
request shows it. Pass `commit-sha` to either action to name another commit.

## Inline annotations

The gate also emits per-test workflow annotations that show inline in the PR: an error on
each new failure, and a non-blocking warning on each known flake — or a distinct notice
reading `test X is quarantined (flaky score 0.86) — not blocking this build` for
auto-quarantined tests, so a quarantined flaky test visibly stops failing the build with a
clear trail.

## Prefer your own tooling?

`flakemetry upload flakemetry-results.json` from
[`@flakemetry/cli`](/guide/cli) does the same over any CI provider, reading
`FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` from the environment.

[`flakemetry gate --base main`](/guide/cli#flakemetry-gate) asks for the same verdict as the gate
action and exits `1` when it blocks. It prints the verdict; the sticky comment, the commit status
and the annotations stay with the action.
