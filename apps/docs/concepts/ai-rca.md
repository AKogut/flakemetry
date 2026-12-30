# AI root-cause analysis

Root-cause is normally manual archaeology — digging through logs, stack traces,
screenshots, and git blame for 20–40 minutes an incident. Flakemetry turns that into a
structured **likely cause + suggested action**, without sending every failure to an LLM.

## Cluster first, ask second

Sending every failure to a model would be slow and expensive. Instead, failures are
**normalized** (secrets and PII scrubbed, volatile detail stripped) and **clustered by
error signature**. Only a signature without an analysis reaches the model; a failure with a
signature analysed before shows the analysis that signature already has. Root-cause without a
per-failure bill.

A signature can be left without an analysis: the provider was down, the budget of the day was spent,
the job ran out of time, or AI analysis was still off. It is analysed the next time the failure
comes back, after the signatures that are new in that run. When the request itself was
[too large or refused](#when-there-is-no-answer-or-an-unreadable-one), the test page says so.

A cluster is wider than a signature: it groups signatures with similar wording, in any language. A new signature in
a known cluster is still analysed, with the cluster's earlier analyses shown to the model, unless
the cluster is marked as a [known issue](#known-issues-cost-nothing).

A signature is the error's message and the start of its stack, without what changes from run to
run: ids, durations, counts, line numbers and quoted values. Two details stay in:

- **Status codes that an assertion compares.** `expected 403 to be 200` and `expected 500 to be 200`
  are two signatures. `expected 3 to be 5` and `expected 4 to be 5` are one.
- **The test's own frames.** Frames from `node_modules` are left out when the stack has others, so a
  library that wraps every assertion does not make different tests fail alike.

The folder of the checkout is left out, so `/home/runner/work/shop/shop/src/cart.ts` on one machine and
`D:\a\shop\shop\src\cart.ts` on another are the same `src/cart.ts`. The worker reads the folder from the
stack: it is what stands before the path of the test, or before `node_modules`. A stack that shows
neither keeps its full paths, and then each folder gives a signature of its own.

## Budget-gated and provider-agnostic

AI RCA is off until a provider is configured. When on, the worker sends only deduplicated
signatures without an analysis and **stops for the day once the token budget is spent**, so the
cost is bounded and predictable. The day is a UTC day. The tokens of every answer count, also when
the answer is not a readable analysis. A request that fails or is cut off returns no token count,
so it cannot be counted.

The size of a request is estimated from its length before it is sent. One that needs more than what
is left of the budget is not sent, and analysis stops for the day. The length of an answer is not
known beforehand, so the last answer of a day can pass the budget by its own tokens. A request
larger than the budget of a whole day is never sent: the test page says how many tokens it needs,
and the other failures are analysed as usual.

The provider is pluggable — hosted **Claude**, a local
**Ollama** model, or any server that speaks the **OpenAI** chat completions API, such as vLLM or
LM Studio — so you can keep failure data entirely on your own infrastructure.

## When there is no answer, or an unreadable one

- **An answer that cannot be read** is paid for. The same signature is asked about again after one
  day, then after two, four and seven days.
- **A request that fails** is tried again the next time the failure comes back. After a second
  failure it waits 5 minutes, and then twice as long each time, up to a day.
- **A request that the provider refuses**, with the status `400`, `413` or `422`, says nothing about
  other failures. It is sent again when the failure comes back after one day, and after two more.
  After the third refusal it is not sent until another model is set, and the test page says so.
  After five refusals in a row the worker leaves the other failures of that run for later.
- **A provider that is down** is not asked for every failure. After two failed requests in a row a
  worker makes none for a minute. The pause doubles while the provider stays down, up to an hour,
  and ends with the first answer. A refused request does not count as a failed one here.

Runs are processed as usual in all of these cases.

## What the model is sent

For one failure the model reads:

- the title, the suite and the file path of the test;
- the type, message and stack of the error;
- how many of the test's recent runs passed, passed on a retry and failed;
- up to four earlier analyses, of other failures of the same test or in the same cluster.

Credentials, email addresses, IP addresses and user names in home paths are taken out of this text
first. Credentials are found by their shape or by the name in front of them, as
[What is stored](/reference/data-governance#what-is-stored) describes, so a secret that looks like an
ordinary word and has no such name stays.

A long text is cut after that. The message and the stack of the error keep 12,000 characters each,
an earlier analysis and its advice 1,500 each, and the names and the type of the error 1,000 each.
What is kept is the start and the end, with a note in between that says how many characters are
missing.

Screenshots, traces and files of your repository are not sent. Some runners quote a few lines of the
test in the error itself, and those lines are part of it.

## What you get

For each signature the RCA panel offers a concise, structured explanation: the likely
cause and a suggested next action, grounded in the normalized failure and its history. It
is a starting point that collapses the first 20 minutes of triage, not a replacement for
judgement.

A repeat failure shows the analysis of its signature, with a note saying which failure it was
written for. When [retention](/reference/data-governance#retention) has pruned that failure,
the analysis stays and the note says the failure is no longer retained.

Provider and budget configuration live in the [Configuration reference](/reference/configuration).

## The same failure, the same answer

An analysis that changes when nothing else has is hard to trust, and impossible to evaluate.
Ollama and OpenAI-compatible servers are asked for a temperature of `0` unless
`FLAKEMETRY_AI_TEMPERATURE` says otherwise, so the model gives its most likely answer instead of
sampling one, and Ollama also gets a fixed seed. Ollama can still word an answer differently
from one run to the next: it reuses the cached start of earlier prompts, and llama.cpp, which
it runs on, does not promise identical arithmetic across cache states. Claude is the exception:
the Claude API refuses a temperature on the API version the SDK uses, and Claude models from
4.7 on sample only at their default, so two analyses of one failure by Claude can read
differently.

The prompt describes other analyses of the same test or cluster only when it carries some.
A first failure is asked about on its own, so the model has no cue to claim it resembles a
previous case.

Failures of the same run are shown as that, not as earlier ones: an outage that fails sixty
tests at once is one event, not sixty recurrences. Analyses from other runs carry how long before
or after this failure they happened. The model also sees how the test did in its recent runs, so
it does not call a test that nearly always passes broken by design.

## A model without a GPU

A local model on CPU is slower than a hosted one: on four cores a 7B model took 25 seconds for
a typical demo failure and up to 51 for the slowest. The Ollama provider allows two minutes
an analysis by default. Analysis happens inside the job that processes the run, so it also
stops when four fifths of the job's lease has passed. A slow model then leaves some new
failures without an analysis until they come back, but it never makes another worker pick the same
run up again.
The [Configuration reference](/reference/configuration#ai-root-cause-analysis) has the
settings.

## Known issues cost nothing

A cluster can be marked as a known issue from the test page, with a tracker reference such as
`JIRA-123`. Every later failure that lands in that cluster is explained from it at once: the
latest analysis of the cluster if there is one, otherwise a pointer to the tracked issue. That
spends no tokens and runs before the provider is considered, so known failures are labelled
even when AI analysis is off or the day's budget is spent. The panel says such an explanation
was taken from the known issue rather than generated by a language model, and links the
reference when it is a web address. A [tracker issue](/guide/tracker) says the same. Clustering itself is lexical and
needs no model; [ADR-0006](https://github.com/AKogut/flakemetry/blob/main/docs/adr/0006-lexical-error-clustering.md)
records why.

## Keeping it honest

An analysis can be marked helpful or not from the RCA panel, and a reviewer can write
what the real cause actually was. Only those written corrections become evaluation
cases — a bare thumbs-down says an answer was wrong without saying what right looks
like, and there is nothing to score against that.

Prompts are versioned, and every report records which version produced it, so a change
in the numbers can be attributed to a prompt rather than guessed at:

```bash
# score the active prompt and keep the result as a baseline
pnpm --filter @flakemetry/worker eval --project <projectId> --write-baseline base.json

# a candidate prompt has to beat it, or the command exits non-zero
pnpm --filter @flakemetry/worker eval --project <projectId> --prompt v5 --baseline base.json
```

A version is never edited once reports carry it. `v3` adds no wording of its own: a failure with
no earlier analyses gets the words of `v1`, which never mention them, and a failure with some
gets the words of `v2`, which say how to weigh them. `v2` sent its history instructions with
every failure, and a model shown none still called a failure consistent with a previous case.
`v4` sends each instruction only with the evidence it is about: the test's recent runs, failures
of the same run, and failures of other runs. `v3` showed analyses without a date or a run, and a
model counted three failures of one run as a third recurrence.

Scoring is keyword recall against the correction, not a model grading a model. It is
blunt and says nothing about whether an explanation reads well, but it is deterministic
and needs no provider to compute — a judge model would make the measure itself a moving
target. An answer that cannot be parsed counts as unanswered rather than merely wrong,
tracked separately, because a prompt that stops emitting JSON is a different failure
from one that explains badly.
