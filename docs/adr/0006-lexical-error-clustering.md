# ADR-0006: Error clustering by token overlap over a GIN index, not pgvector

- **Status**: accepted
- **Date**: 2026-08-04

## Context

Clustering groups failures that are the same bug despite surface differences, so that a
known failure can be labelled and its root-cause analysis reused. #37 set two acceptance
criteria: a new failure maps to an existing cluster when it has the same root cause, and
clustering runs without LLM calls. Its scope listed embeddings for normalised signatures,
stored with pgvector.

The clustering in place before #221 had two defects:

- **Candidates came from a recency window.** The worker read the 1000 most recently seen
  signatures of the project and compared the incoming failure against those. Once a project
  passed 1000 distinct signatures, a failure whose cluster mates had aged out of that window
  matched nothing and opened a cluster of its own. Nothing logged and nothing failed: it looked
  exactly like a new error.
- **A cluster id pointed at nothing.** It was a bare `randomUUID()` with no row behind it, so a
  cluster had no label, no counters, and nowhere to store the known-issue reference the schema
  had declared since the start.

## Decision

Signatures are matched by the words they share, found through an index, in plain Postgres.

- Each `error_signature` row stores its tokens in `tokens TEXT[]` with a GIN index. Tokens are
  the lower-cased words of three or more letters, in any alphabet, in the message and stack
  template, after hex values, long hex ids and digits are removed. Shorter words count in Chinese,
  Japanese and Korean, where two characters are often a whole word
  ([`packages/core/src/clustering.ts`](../../packages/core/src/clustering.ts)).
- Candidates are the signatures of the same project whose tokens overlap the failure's, ordered
  by the size of the overlap and then by recency, at most 200
  ([`apps/worker/src/clustering.ts`](../../apps/worker/src/clustering.ts)). The best match wins
  however old it is.
- The nearest candidate by Jaccard similarity of the token sets decides the cluster when the
  similarity is at least the threshold: 0.5 by default, `FLAKEMETRY_CLUSTER_THRESHOLD` to change
  it. Below it, the failure opens a new cluster.
- A cluster is a row in `error_cluster` with a label, first and last seen, and
  `knownIssueRef`. The migration in #221 backfilled one row for every cluster id already in use,
  so no existing grouping was lost.

The reasoning, from #221: for stack traces the signal lives in identifiers and frame names,
where lexical overlap is a stronger signal than general-purpose sentence embeddings. Both
acceptance criteria of #37 are met without an extension.

## Alternatives considered

- **Embeddings in pgvector**, as #37 proposed. It would have meant swapping the Postgres image
  from `postgres:16-alpine` to `pgvector/pgvector:pg16`, which moves from musl to glibc. Doing
  that just as the project went out for testing risked text-index collation on existing volumes,
  for a gain neither acceptance criterion asked for.
- **Keeping the recency window and raising its size.** A larger window moves the point at which
  matching silently stops; it does not remove it. The index makes the cost of finding candidates
  depend on overlap rather than on how many signatures a project has.

## Amendment: a run with many new errors

Ranking the candidates in the database costs time in proportion to the errors that share a word with
the new one. For a run in which every failure is a new error, that adds up to the square of their
number: 5,000 of them took almost seven minutes, and the queue waited.

When a run brings more than 20 new errors, the worker reads the words of the stored ones once, compares
in memory, and stores the signatures and their clusters in one transaction
([`apps/worker/src/new-signatures.ts`](../../apps/worker/src/new-signatures.ts)). The same 5,000 take
less than a minute. The rule is the same: the nearest signature above the threshold, then the largest
overlap, then the most recent. Two things differ:

- All signatures are candidates, not the 200 with the largest overlap.
- At most 100 million pairs are compared. A run with 5,000 new errors is compared with the 20,000
  signatures seen last, and the worker's log says so when a project has more.

## Consequences

- The Compose stacks and CI keep the stock `postgres:16-alpine` image, and an operator
  bringing their own Postgres has no extension to install.
- Matching is deterministic and needs no provider, so known failures are labelled whether or
  not AI analysis is configured or within budget.
- Two failures with the same cause but no words in common do not cluster. One threshold applies
  to every project on an instance.
- Clustering is its own module, tested on its own: overlap ranking beating recency, a signature
  never matching itself during backfill, project isolation, and idempotence.
