# What is a test, if you can rename it?

*Andrii Kohut · December 2026*

A test called `renders` lived in two files of one project. In the first file it always passed. In the second it always failed. After six runs my own tool showed one test called `renders`, unstable, with a flaky score of 0.76.

Neither of them was flaky. One was fine and one was broken. The tool had looked at two tests, decided they were the same one, and then reported, correctly, that this test could not make up its mind.

Everything [Flakemetry](https://github.com/AKogut/flakemetry) says about a test depends on its history: the score, the trend, the commit that broke it, what it costs. So the first question is not whether a test is flaky. It is which results belong to the same test. I got that wrong in both directions before I got it right.

## The obvious key forgets

The obvious identity is the file, the suite and the title. It is exact, cheap, and it breaks on the day you need it.

Move a folder and every test in it is new. Fix a typo in a title and that test is new. The history does not move with them, so a test that has been unstable for three months starts again with a clean record. That happens during a refactor, which is when you most want to know what a test was like before.

Asking people to add an id to every test would solve it. Nobody does that to a suite with two thousand tests in it.

## Three levels

So the server decides, in three steps, and the first one that matches wins.

1. **Exact.** The file, the suite, the title and the parameters are the same. This is nearly every test in nearly every run.
2. **Moved.** The suite, the title and the parameters are the same, and the file is another one.
3. **Renamed.** The file and the suite are the same, and the titles are close.

"Close" is the share of words two titles have in common. There is no model and no magic in it, and you can check it by hand:

| Before | After | Words in common | Result |
| --- | --- | ---: | --- |
| `adds a coupon to the cart` | `adds a valid coupon to the cart` | 0.86 | the same test |
| `shows the total` | `shows the total with tax` | 0.60 | the same test |
| `rejects an expired card` | `rejects a declined card` | 0.33 | a new test |
| `should log in` | `logs in` | 0.25 | a new test |

The line is at 0.5. The last row is a miss: a person sees at once that it is the same test. I left it that way on purpose. A missed rename costs one test its history, and you can join the two on the test's page. A wrong match mixes two histories, and nobody notices.

That is the rule behind the rest of this post. **When in doubt, forget.** If `pays with a visa card` and `pays with a paypal card` are both gone, and `pays with a card` appears, it could be either. The engine does not flip a coin. It starts a new test.

## A move needs an empty place

The second level had the bug from the beginning of this post. It took any known test with the same name in another file as one that had moved. It never asked whether the known test was still where it used to be.

Once you see it, the fix is one sentence. **A test has moved only if it is gone from its old place.** `renders` in `src/cart.test.ts` is still there, so `renders` in `src/login.test.ts` is somebody else.

The sentence is short and the word "gone" is not. A run does not show you the whole suite:

- **Shards.** The old file may be in a shard that has not arrived yet. So the engine also looks at the other runs of the same commit.
- **A laptop.** Someone runs one file. The rest of the suite has not been deleted. Local runs are compared only with themselves.
- **A folder.** `src/` becomes `src/pages/`, and forty files in it have a test called `renders`. Every old one is gone and every new one could be any of them. The file name decides, so `cart.test.ts` gets the history of `cart.test.ts`.

And sometimes the first guess is wrong with everything known at that moment, because the proof arrives an hour later in another shard. So every result remembers how it was matched. The first run that shows both tests side by side separates them, and each takes its own results back.

## Getting it back has to be exact

People can join and split tests by hand, and they can undo a join. That sounds like the easy part. It is where I lost the most data.

Two tests had a year of daily history each: 730 rows. The raw results behind the old days were long gone, because retention deletes them, and the daily rows are all that remains. A join rebuilt the days from the raw results, found none, and left 0 rows.

Nothing failed. The page showed a joined test with a short history, and that looks normal.

Now a day is rebuilt only if the results that are left account for everything the day has counted. Otherwise the two rows are added. A join stores what its undo needs, and an undo gives a test back its old id, so old links work too. I do not trust myself to think of every case here, so the checks are random: 1,500 made-up histories with joins, splits, undos and deletions at any point, and at the end the counts have to add up.

## What I took from it

**Identity is a decision, so write it down.** Every match that is not exact is recorded, with the level and the share of common words. If a history looks strange, you can see which rename brought it there.

**Prefer the mistake that shows.** A test that lost its history looks new, and someone asks why. A test with somebody else's history looks flaky, and someone puts it in quarantine.

**Small examples hide it.** My tests for moving a file had one file in them. Any real suite has `renders` forty times.

The [page on test identity](/concepts/test-identity) has the exact rules, and [the code](https://github.com/AKogut/flakemetry/blob/main/packages/core/src/identity.ts) is about 240 lines without a dependency. The [live demo](https://akogut.github.io/flakemetry/demo/) runs it on real suites every night.

If you have a refactor that breaks it, I would like to see it.
