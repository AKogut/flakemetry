# ADR-0011: A run sent in several OTLP exports is held by trace and assembled once

- **Status**: accepted
- **Date**: 2026-12-01

## Context

An OpenTelemetry SDK hands finished spans to a batch span processor, which exports at most 512
spans at a time and also on a five-second timer. A test run of a few hundred tests with their
steps therefore reaches `POST /v1/traces` as several requests. The `test.run` span ends last, so
it comes in the final export, or, when the JavaScript SDK flushes, in one of several exports sent
at the same moment.

`/v1/traces` mapped each request as a whole run (#559). A request without the run span got
`400`, and the request carrying it was stored as a run holding only its own cases. With the
smoke run of #557 and `OTEL_BSP_MAX_EXPORT_BATCH_SIZE=3`, the Python SDK sent three requests;
two were refused and the third was stored as one execution with no spans. Flakemetry's own
reporters send a run in one export, and the self-hosting guide asked every other sender to do
the same, which a stock SDK does not do for a run of any size.

Measured for this change, a run of 400 cases with three child spans each, 1,601 spans, left both
SDKs with their default batch processor as four requests: 512, 512, 512 and 65 spans. The
JavaScript SDK sent the last three together, and the one carrying the run span was answered
second.

What constrains the fix:

- **Idempotency (#409).** A repeated idempotency key is a re-delivery when its executions match,
  and is dropped. When they differ, the batch is stored under a sibling key as a run of its own.
  The digest covers each execution's identity, status, attempt and duration, not its spans.
- **Reprocessing (#234).** The processor rewrites a run in place by ordinal, and keeps the
  execution id stored at each ordinal, because RCA reports and artifacts point at those ids.
- **Transactions (#234).** Prisma ends an interactive transaction after five seconds unless told
  otherwise, and a statement per span would be the shape that broke ingestion before.
- **Limits.** One body is at most 8 MB, 16 MB once decompressed. The queue sheds load with `503`
  at its depth limit.
- **Tenancy and data rights (#250).** Every row a project holds is scoped by project and org,
  counted by the erasure's residue check and classified by the export's coverage guard.

## Decision

Every span that reaches `/v1/traces` is held in Postgres under its project and trace id. When the
trace's `test.run` span has arrived, and either the run has as many spans as it declared or 15
seconds have passed since the run span arrived, the worker assembles every held span of the trace
into one batch and enqueues it through the existing queue, so identity, attempts, retries,
artifacts, spans and scoring go through the path a single export takes. A span that arrives after
that is refused in the OTLP partial success and counted. A trace that never gets its run span is
expired 6 hours after its last span and shown on the runs page.

### Storage

Two tables (`packages/db/src/otlp-staging.ts`):

- `otlp_trace`, one row per project and trace id: its state (`staging`, `assembled`, `expired`,
  `failed`), when its first, last and run span arrived, how many spans it holds and declared,
  how many came late or over the limit, its idempotency key, the distinct resources its spans
  came with, and the job it became.
- `otlp_staged_span`, keyed by project, trace id and span id. Each row is the decoded span as
  OTLP/JSON and the digest of its resource.

The primary key is the deduplication. A retried export, or a span sent twice in one request, is
inserted with `ON CONFLICT DO NOTHING` and counted as a duplicate, not stored again.

A request is one transaction per trace in it. It upserts the trace row, which locks it, inserts
every span of the request in one statement through `jsonb_to_recordset`, and updates the
counters. Exports of one trace that arrive together wait on that row lock instead of losing
counts; eight overlapping exports at once stored all 410 distinct spans. Assembly is one
transaction too: it takes a ready trace with `FOR UPDATE SKIP LOCKED`, reads its spans, maps
them, inserts the job through `IngestionQueue` on the same transaction and marks the trace
assembled, so either both the job and the new state exist or neither does. For that the queue
now inserts with `ON CONFLICT DO NOTHING` instead of catching a unique violation, which would
abort the transaction around it. Both transactions get the processor's headroom of 120 seconds,
but at the largest size the contract takes they need a fraction of a second:

| A run of 5,000 cases with 3 child spans each, 20,001 spans | Measured |
| --- | --- |
| Exports of 512 spans, as OTLP/JSON | 40, the largest 188,711 bytes |
| Staging them through the API, one after another | 944 ms in all; 21 ms the median export, 99 ms the slowest |
| Held in Postgres | 20,001 rows, 9.3 MB of span JSON, 15.8 MB with the indexes |
| Assembly, one transaction | 309 ms, giving a job payload of 4.2 MB |
| Processing the batch, unchanged | 9.0 s for 5,000 executions and 15,000 spans |

Spans are ordered before they are mapped: by end time, then start time, then span id. That is
the order a batch span processor exports them in, and it does not depend on which request a span
came in or when. The same spans give the same batch, byte for byte, whether they arrived in one
request, in four, reversed, or with an export retried.

The queue was the other place to hold them. A job is a batch the worker can process, and its
deduplication is per batch: a job per partial export would need a second kind of payload, would
deduplicate nothing at the span level, and would stay in the table like every other job.

### Completion

A trace is ready when its run span has arrived and either of these holds:

- **It has the spans it declared.** `flakemetry.trace.span_count` on the `test.run` span says how
  many spans the trace holds, the run span included. The SDK behind the reporters sets it. When
  one request carries all of them, the run is enqueued from that request without being held,
  as it was before, so the reporters' runs arrive as fast as they did.
- **15 seconds have passed since the run span arrived.** A batch span processor hands every span
  that ended before the run span to an export that starts no later than the run span's: the
  JavaScript SDK exports one batch at a time until a flush, which starts the rest together, and
  the Python SDK exports one at a time. Both exporters give one export 10 seconds, retries
  included: the JavaScript exporter retries five times with a backoff of one to five seconds, the
  Python exporter six times, both honour `Retry-After`, and both stop at the deadline of
  `OTEL_EXPORTER_OTLP_TIMEOUT`, 10 seconds by default. So 10 seconds after the run span arrives,
  everything an SDK exporting directly will deliver for that run has arrived. The other 5 are
  margin. The PR gate action asks for a run ten times, three seconds apart, so a run assembled 15
  seconds after its last export still reaches it.

Times are compared in the database's clock, as the queue's are (ADR-0004). The grace is
`FLAKEMETRY_OTLP_GRACE_MS`. A collector between the SDK and Flakemetry retries a failed export
for up to five minutes by default and exports from several consumers at once, so an instance fed
through one should raise it to match the collector's retry settings.

### After assembly

The other choice was to assemble again, as a second batch for the same run, when a span arrives
late. Read against the queue and the processor, that does not work:

- If the late span is a step or an HTTP span, the second batch has the same executions as the
  first, so the queue takes it for a re-delivery and stores nothing. The span is lost without a
  word.
- If it is a case, the executions differ, so the queue stores it under a sibling key as a second
  run of the same tests, which is what #409 does for a matrix job.
- Making it replace the first batch would need a new operation on the queue, and the processor
  would then rewrite the run by ordinal. Ordinals follow start times, so a late case in the
  middle moves every execution after it to a new ordinal, and the ids RCA reports and artifacts
  point at would belong to other tests. Scoring and the rollups would count the run twice.

So a trace is assembled once. A span that arrives after its run was assembled is answered
`200` with `partialSuccess` counting it in `rejectedSpans` and saying why, which both SDKs log
as a warning, and it is counted on the trace. The held spans are kept for 15 minutes after
assembly, a collector's default retry window with room to spare, so a retry of an export the API
already has is still recognised as a duplicate and not refused as late. After that the trace's
row and spans are deleted, unless something was missing from it, in which case the row stays and
the runs page says so.

### Expiry

A trace whose run span has not arrived is expired when no span of it has arrived for 6 hours. Its
spans are deleted, its row stays as `expired`, and the runs page lists it beside the batches that
failed every retry (#235), with its trace id, idempotency key and the number of spans it held. A
span of it that arrives later, the run span included, is refused as late, so an expired run
never turns into a run holding only its tail.

The clock starts at the last span, not the first. A run exports for as long as it runs, every few
seconds while anything finishes, so a long run is not old, only a silent one is. Six hours is the
longest a job runs on GitHub's hosted runners, so a trace that has received nothing for that long
belongs to a process that has stopped, cancelled or killed before it could end its run span. A
shorter time could expire a run that is still going, in the middle of one long test with no steps
reported. A longer one holds a cancelled run's spans for longer and reports it later. CI that runs
longer jobs than that raises `FLAKEMETRY_OTLP_EXPIRY_MS`.

An expired trace is not stored as a partial run. Without its run span it has no status, no start
or end and no resource to fall back on, and a run that never finished would count in every
score of the tests it touched.

### Limits and backpressure

- Each request keeps the body limits it had. A run can now be larger than one body in all: the
  5,000-case run #557 measured is 10.8 MB as OTLP/JSON in one request, over the limit, while the
  one above went as 40 requests of under 200 KB, as a batch processor sends it.
- One trace holds at most 100,000 spans, five times the 5,000-case run. Past that, spans other
  than the run span are refused in the partial success and counted on the trace, which is
  assembled from what it has.
- The reporters use this for a run larger than one body (#670). They cut it into exports of at most
  8 MB and start another run, under the same CI run id, at 5,000 executions, 100,000 spans or 24 MB
  of results. The last limit is the worker's memory, not the database's: with the 384 MB heap Node
  takes in the chart's 768 MB container, a trace of 99,955 spans was assembled and processed at 41 MB
  of results in 7 seconds, and at 65 MB the worker ran out of heap.
- An OpenTelemetry SDK or a collector knows nothing of that limit of 5,000 executions, so the server
  applies it. A trace with more is cut when it is assembled, by the same code the reporters use, and
  its parts are enqueued in one transaction (#931).
- `FLAKEMETRY_MAX_STAGED_SPANS`, 2,000,000 by default, bounds the spans held for runs that have
  not been assembled. A request that would add to them is answered `503` with `Retry-After` once
  it is reached, as the queue does at its depth. A request that brings a whole run is still
  taken, and the queue's own limit still applies first.

### Tenancy and data rights

The project is part of every key, so a trace id seen in two projects stays two traces and two
runs, each of its own spans. Both tables carry `org_id` and `project_id` and cascade from the
project, so the erasure deletes them and its residue check, which asks the database for every
table with those columns, counts them. Both are in the export, since held spans are the project's
data and are in no other dataset yet.

## Alternatives considered

- **Keep refusing a request without a run span.** It is the defect. The OTLP specification asks a
  server to answer a request it can take in part with `200`, so a correct SDK does not retry it,
  and every stock SDK splits a run of more than 512 spans.
- **Assemble again under the same idempotency key.** See [After assembly](#after-assembly).
- **Hold spans in the API's memory.** A restart loses them, and with several API replicas the
  exports of one run land on different processes.
- **Wait for a quiet period instead of a fixed grace.** An export being retried sends nothing
  while it waits, so silence does not mean it is done. The SDKs' deadline does.
- **Store an expired trace as a partial run.** See [Expiry](#expiry).
- **Keep asking senders to export a run in one request.** Every SDK can be configured to, with a
  delay longer than the run and a batch larger than it, but none does by default, and the batch
  span processor still drops what does not fit its queue.

## Consequences

- A stock OpenTelemetry SDK works with its defaults, whatever the size of the run, and a run can
  be larger than one request body.
- A run without a declared span count is assembled 15 seconds after its run span arrives, so it
  appears that much later than a single export did. The reporters declare it and do not wait.
- A held run is written twice, as spans and then as the job's payload, and its spans stay for
  15 minutes after that.
- A span that arrives after its run was assembled is not stored. The sender is told and the runs
  page counts it, but a collector that retries for longer than the grace needs the grace raised.
- The proof is in the reporters smoke (`reporters.yml`): the 1,601-span run is sent in one export,
  and as the JavaScript and Python batch processors split it, and the job fails unless all three
  are stored identically.
