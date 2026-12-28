# Your first insight

Once a few runs have landed, the dashboard turns them into answers. Here is the path from
raw runs to a decision.

## 1. A run, test by test

Each row of **Runs** opens the run. The four numbers under **Attempts** in the list are passed,
failed, flaky and skipped, and the run page repeats them with their names. Each counts attempts,
not tests, so a test retried twice counts three times. A
green row with failures in it is a run whose failed attempts all passed on a retry: the
page says so, lists those tests with every attempt, and puts the tests that failed for good
first, each with the start of its error. A failure that scoring sets aside, because most of
the suite failed in that run or many tests failed the same way while the test passed on that
commit elsewhere, says so with its reason code. A run that failed before reporting any test
says that too. Each test links to its page with that execution selected, and to its trace
where it recorded one. Each list shows its first 100 tests in file order, and
`GET /v1/runs/{id}` returns every execution of the run.

## 2. The flaky board

The flaky board ranks tests that have needed a retry or failed outside a run where most of
the suite failed, by flaky score, worst first. The score is a Beta-Binomial estimate with
exponential time-decay — recent behaviour counts for more than last month's. A test with
neither is not ranked, because its score only says how little history it has. A single red
run still does not brand a test as flaky: quarantine needs enough runs and a score above the
bar.

The board sorts by any column and finds a test by its name, file or owner. Next to each
score are the last 20 tries of the test: a low bar passed, a full bar failed, and a bar
broken in two passed on a retry. Press `/` or Ctrl+K on any page of a project to jump to a test,
a run or a page.

## 3. Reason codes

Open a test and the score breaks into **reason codes** — the human-readable evidence
behind the number:

- **same commit, different result** — the strongest flaky signal: the code did not change
  but the outcome did.
- **pass-on-rerun** — failed, then passed on retry with no code change.
- **high flip rate** — the verdict keeps changing from one execution to the next.
- **failing alone** — it was the only failure in its run, which points at the test rather than
  the environment.

Because every score ships with its reasons, you can trust it — or argue with it — instead
of taking a black-box number on faith. See [Flaky scoring](/concepts/flaky-scoring) for
the model and the [full list of codes](/concepts/flaky-scoring#reason-codes).

At the top of the page is every one of the last 60 tries, with its duration. Choose one
to see its error and its commit, and step from one failure to the next. The page also counts
the different errors: one error that keeps coming back points at one cause, and several point
at more. A try that recorded a trace opens as a waterfall, where **Go to the error** leads to
the deepest span that failed.

## 4. Test history that survives refactors

A test's history does not reset when you move or rename its file. The
[test identity engine](/concepts/test-identity) stitches executions across refactors, so
the flaky score reflects the test's real long-run behaviour rather than the age of its
current file path.

## 5. Root-cause on failures

For each failure signature, the [AI RCA](/concepts/ai-rca) panel offers a
structured "likely cause + suggested action". Failures are normalized and clustered first,
so only a signature without an analysis reaches the model — root-cause without a per-failure
LLM bill.

## 6. Guard your pull requests

Wire the [GitHub Action](/guide/github-action) in and every PR gets a sticky comment plus a
quality gate that distinguishes _new_ failures this change introduced from tests that
already flake on the base branch — blocking only what the change actually broke.

## 7. Track the trend

The **Test health** page answers the executive question: is flakiness improving or
degrading? It reports the **tests that passed on a retry** each week, the tests that **crossed
the quarantine bar** and came back under it, how long they stayed above it, the current
**quarantine backlog**, and the overall reliability trend — over a time range up to a quarter.
More tests passing on a retry week after week is the early warning that flakiness is winning.
