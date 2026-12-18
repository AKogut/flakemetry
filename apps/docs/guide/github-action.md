# GitHub Action

The GitHub Action wires Flakemetry into CI: it uploads results, comments a sticky flaky
summary on the PR, and runs a quality gate — each step runs even when tests fail and never
blocks the build unless you ask it to.

## Full workflow

Let the test step write the results file, then upload it:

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
the log has the status, the error and the first field that is wrong.

CODEOWNERS and notification routing are
[sent only by the reporter](/guide/reporters#what-a-reporter-sends). To sync them, give the test step
`FLAKEMETRY_ENDPOINT` and `FLAKEMETRY_TOKEN` as well.

::: warning Results from a fork
A results file names the files to send. If a job that holds secrets uploads a results file made by a
pull request from a fork, the pull request chooses which files of that workspace are sent to your
Flakemetry. Hidden files and `.git` are never sent, but keep other secrets out of that workspace.
:::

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

## The quality gate

The gate compares the PR run against the base branch and distinguishes _new_ failures this
change introduced from tests that already flake on the base. It posts a sticky verdict
comment, sets a `flakemetry/gate` commit status, and fails the step only on new failures
(`strictness: new`) — flip to `any` to block known flakes too, or `off` for report-only. It
needs `permissions: pull-requests: write` and `statuses: write`.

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
