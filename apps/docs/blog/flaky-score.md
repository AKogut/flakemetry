# A flaky score you can argue with

*Andrii Kohut · December 2026*

Two tests each failed on 4 of the last 20 nights. One of them scores 0.23 in my tool, and the other one 0.71.

The difference is a retry. The second test ran again on those four nights and passed. The code was the same, the commit was the same, and the answer was not. That is close to proof. The first test only failed sometimes, on a different commit every night, and any of those commits may have broken it.

A failure rate gives both of them 20%. That is why [Flakemetry](https://github.com/AKogut/flakemetry) does not use one. It uses a sum you can do on paper, and this post does it on paper.

## Why not a model that learns

A score here does real things. It can put a test in quarantine, and then the test stops failing the build. If someone asks me why, "the classifier said 0.83" is not an answer. They cannot check it, and neither can I.

So there were two rules from the start. The same history always gives the same number, and the number comes with its reasons.

## Six questions

Every signal is a number from 0 to 1, and each one is a question a person would ask.

| Question | Weight |
| --- | ---: |
| Did one commit give different results? | 0.40 |
| How often does it fail, with recent days counting more? | 0.20 |
| How often does the result change from one run to the next? | 0.15 |
| When it failed and ran again, did it pass? | 0.10 |
| How mixed are its passes and failures? | 0.10 |
| Does it fail alone? | 0.05 |

Multiply, add, done. Here is the test from the beginning, with a retry on four of 20 nights:

```
different results on one commit   1.00 × 0.40 = 0.400
recent failures                   0.22 × 0.20 = 0.043
changes between runs              0.35 × 0.15 = 0.052
passed on the rerun               1.00 × 0.10 = 0.100
mix of passes and failures        0.65 × 0.10 = 0.065
failed alone                      1.00 × 0.05 = 0.050
                                                0.71
```

Take the retries away and the first and the fourth line are zero. That is the distance between 0.71 and 0.23, give or take 0.02.

The weights are my judgement. I did not fit them to anything, and I would rather say so than hide it behind a decimal. What they encode is an order: the same code with a different result is worth more than everything else you can see from outside.

## What the numbers look like

These are all 20 nights, one run a night, a new commit each time:

| History | Score |
| --- | ---: |
| Passes every night | 0.01 |
| Fails once, no retry | 0.12 |
| Fails every night | 0.24 |
| Passes and fails in turn, no retries | 0.40 |
| Fails once, and the retry passes | 0.61 |
| Every second night needs the retry | 0.82 |
| Every night needs the retry | 0.90 |

The third row is the one I care about most. A test that fails every night is broken, not flaky. It is the most reliable test in the table. It should be loud in your build and quiet on a flaky board.

The bar for quarantine is 0.8, so a test has to need its retry about every second night before anything happens to it by itself. Hiding a test is a bigger decision than showing it.

## One failure is not 100%

A new test that failed once has a failure rate of 100%. A new test that passed once has 0%. Neither is knowledge.

The second signal starts from a guess, one pass and one failure that never happened, and lets the real results push it. After one failure it says 0.67, and after 20 failures 0.93. It approaches certainty and never claims it. This has a name, a Beta-Binomial estimate, and it is two counters and a division.

The counters also fade. A result that is 14 days old counts half, and one that is 28 days old counts a quarter. Ten failures in a row leave the signal at 0.81. With a pass every second day it is at 0.42 after two weeks, and at 0.24 after four.

## Evidence that is not evidence

Most of the work was in what not to count.

- **The night the emulator died.** Four hundred tests fail together, and that says nothing about any of them. If at least 5 tests failed and they were at least half of the run, those failures are left out, and each test says how many.
- **The night one service was down.** Fewer tests, one error. If they share the error, and the same test passed on the same commit in another run, the failure is left out too.
- **The commit nobody knows.** A run without a commit was stored as `0000000`. Two of those looked like the same code, so a test that failed on 4 of 20 such runs got the strongest signal in the table for free: 0.62 instead of 0.22. Now a run like that is compared only with itself.

I found the third one in December, five months after I wrote the model. The number was wrong and the reason under it was wrong with it: "different results on 1 identical commit(s)". That sentence is how you find such a bug. Nobody would have questioned a bare 0.62.

## What it gets wrong

**It forgets slowly.** One retry on one night, then 90 clean nights, and the score is still 0.57. Only one of the six signals fades with time. The other five count an old result like a new one, until it leaves the window of 500 executions.

**It depends on how you run.** Only commits with two results can disagree with themselves. If no commit ran twice except the one that was retried, that is one commit out of one. If every commit runs twice, it is one out of 31, and the same single retry followed by 30 clean nights gives 0.18 instead of 0.59.

So the score is good for an order and bad for a verdict. "Which tests should I look at first" works. "Is this test flaky, yes or no" does not, and the page that answers what flaked this week counts retries and does not use the score at all.

I know how to make both better, and each way costs some of the arithmetic you can do on paper. I have not decided yet.

## Argue with it

On the [live demo](https://akogut.github.io/flakemetry/demo/), every test on the flaky board shows its reasons. The [page on scoring](/concepts/flaky-scoring) has the exact rules, and [the code](https://github.com/AKogut/flakemetry/blob/main/packages/core/src/scoring.ts) is one file of about 400 lines. The numbers here are from version 0.6.0 of the model, and every stored score names the version that made it.

If it is wrong about one of your tests, send me the history. It is a list of passes and failures, and we can both do the sum.
