import { randomUUID } from 'node:crypto'

import { MAX_SPANS_PER_TRACE } from '@flakemetry/contracts'
import type { Prisma, PrismaClient } from '@prisma/client'

import { type EnqueueResult, IngestionQueue } from './queue'
import { scrubResources, scrubStagedSpan, storable } from './scrub'

export const OTLP_TRANSACTION_LIMITS = { timeout: 120_000, maxWait: 15_000 }

export type OtlpTraceSettledState = 'assembled' | 'expired' | 'failed'

export interface StagedSpanInput {
  spanId: string
  resource: string
  span: Prisma.InputJsonValue
  run: boolean
}

export interface RunPart {
  idempotencyKey: string
  payload: Prisma.InputJsonValue
}

export interface AssembledRun {
  idempotencyKey: string
  parts: RunPart[]
}

export interface ReceiveInput {
  orgId: string
  projectId: string
  traceId: string
  resources: Record<string, Prisma.InputJsonValue>
  spans: StagedSpanInput[]
  declaredSpans: number | null
  idempotencyKey: string | null
  whole: AssembledRun | null
}

export type ReceiveOutcome =
  | { kind: 'enqueued'; jobId: string; deduplicated: boolean }
  | { kind: 'staged'; staged: number; duplicates: number; excess: number }
  | { kind: 'late'; late: number; duplicates: number; state: OtlpTraceSettledState }

export interface StagedTrace {
  id: string
  orgId: string
  projectId: string
  traceId: string
  resources: Record<string, unknown>
  spans: { resource: string; span: unknown }[]
}

export type AssemblyResult =
  | { outcome: 'assembled'; projectId: string; traceId: string; spans: number; jobId: string }
  | { outcome: 'failed'; projectId: string; traceId: string; spans: number; error: string }

export interface ExpiredTrace {
  projectId: string
  traceId: string
  spans: number
}

interface TraceRow {
  id: string
  state: 'staging' | OtlpTraceSettledState
  spanCount: number
  inserted: boolean
}

const interval = (ms: number): string => `${Math.max(0, Math.trunc(ms))} milliseconds`

const enqueueParts = async (
  tx: Prisma.TransactionClient,
  { orgId, projectId }: { orgId: string; projectId: string },
  parts: readonly RunPart[],
): Promise<EnqueueResult> => {
  const queue = new IngestionQueue(tx)
  const receipts: EnqueueResult[] = []
  for (const part of parts) receipts.push(await queue.enqueue({ orgId, projectId, ...part }))
  const [first] = receipts
  if (!first) throw new Error('a run has no part to store')
  return { ...first, deduplicated: receipts.every(({ deduplicated }) => deduplicated) }
}

export class OtlpStaging {
  private readonly maxSpansPerTrace: number

  constructor(
    private readonly prisma: PrismaClient,
    options: { maxSpansPerTrace?: number } = {},
  ) {
    this.maxSpansPerTrace = options.maxSpansPerTrace ?? MAX_SPANS_PER_TRACE
  }

  async receive(received: ReceiveInput): Promise<ReceiveOutcome> {
    const input = storable(received)
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<TraceRow[]>`
        INSERT INTO otlp_trace (id, org_id, project_id, trace_id)
        VALUES (${randomUUID()}::uuid, ${input.orgId}::uuid, ${input.projectId}::uuid, ${input.traceId})
        ON CONFLICT (project_id, trace_id) DO UPDATE SET trace_id = otlp_trace.trace_id
        RETURNING id, state::text AS state, span_count AS "spanCount", (xmax = 0) AS inserted
      `
      if (!row) throw new Error(`trace ${input.traceId} could not be staged`)

      if (input.whole && (row.inserted || row.state !== 'staging')) {
        const { jobId, deduplicated } = await enqueueParts(tx, input, input.whole.parts)
        await tx.$executeRaw`
          UPDATE otlp_trace
          SET state = 'assembled',
              job_id = ${jobId}::uuid,
              idempotency_key = ${input.whole.idempotencyKey},
              span_count = ${input.spans.length},
              declared_spans = ${input.declaredSpans},
              late_spans = 0,
              excess_spans = 0,
              last_error = NULL,
              run_span_at = COALESCE(run_span_at, now()),
              last_span_at = now(),
              settled_at = now()
          WHERE id = ${row.id}::uuid
        `
        return { kind: 'enqueued', jobId, deduplicated }
      }

      if (row.state !== 'staging') {
        const unseen = await this.unseen(tx, input, input.spans)
        await tx.$executeRaw`
          UPDATE otlp_trace SET late_spans = late_spans + ${unseen} WHERE id = ${row.id}::uuid
        `
        return {
          kind: 'late',
          late: unseen,
          duplicates: input.spans.length - unseen,
          state: row.state,
        }
      }

      const full = row.spanCount >= this.maxSpansPerTrace
      const accepted = full ? input.spans.filter((span) => span.run) : input.spans
      const excess = full
        ? await this.unseen(
            tx,
            input,
            input.spans.filter((span) => !span.run),
          )
        : 0

      const rows = accepted.map((span) => ({
        span_id: span.spanId,
        resource: span.resource,
        span: scrubStagedSpan(span.span),
      }))
      const [inserted] = await tx.$queryRaw<{ count: number }[]>`
        WITH incoming AS (
          INSERT INTO otlp_staged_span (org_id, project_id, trace_id, span_id, resource, span)
          SELECT ${input.orgId}::uuid, ${input.projectId}::uuid, ${input.traceId},
                 x.span_id, x.resource, x.span
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
            AS x(span_id text, resource text, span jsonb)
          ON CONFLICT DO NOTHING
          RETURNING 1
        )
        SELECT count(*)::int AS count FROM incoming
      `
      const staged = inserted?.count ?? 0
      const carriesRun = input.spans.some((span) => span.run)

      await tx.$executeRaw`
        UPDATE otlp_trace
        SET span_count = span_count + ${staged},
            excess_spans = excess_spans + ${excess},
            last_span_at = now(),
            run_span_at = CASE WHEN ${carriesRun} THEN COALESCE(run_span_at, now()) ELSE run_span_at END,
            declared_spans = COALESCE(declared_spans, ${input.declaredSpans}),
            idempotency_key = COALESCE(${input.idempotencyKey}, idempotency_key),
            resources = resources || ${JSON.stringify(scrubResources(input.resources))}::jsonb
        WHERE id = ${row.id}::uuid
      `
      return { kind: 'staged', staged, duplicates: accepted.length - staged, excess }
    }, OTLP_TRANSACTION_LIMITS)
  }

  private async unseen(
    tx: Prisma.TransactionClient,
    input: Pick<ReceiveInput, 'projectId' | 'traceId'>,
    spans: readonly StagedSpanInput[],
  ): Promise<number> {
    if (spans.length === 0) return 0
    const [row] = await tx.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM unnest(${spans.map((span) => span.spanId)}::text[]) AS incoming(span_id)
      WHERE NOT EXISTS (
        SELECT 1 FROM otlp_staged_span s
        WHERE s.project_id = ${input.projectId}::uuid
          AND s.trace_id = ${input.traceId}
          AND s.span_id = incoming.span_id
      )
    `
    return row?.count ?? 0
  }

  async stagedSpans(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ count: bigint | number }[]>`
      SELECT COALESCE(sum(span_count), 0)::bigint AS count FROM otlp_trace WHERE state = 'staging'
    `
    return Number(row?.count ?? 0)
  }

  async assembleNext(
    build: (trace: StagedTrace) => AssembledRun,
    options: { graceMs: number },
  ): Promise<AssemblyResult | null> {
    return this.prisma.$transaction(async (tx) => {
      const [trace] = await tx.$queryRaw<Omit<StagedTrace, 'spans'>[]>`
        SELECT id, org_id AS "orgId", project_id AS "projectId", trace_id AS "traceId", resources
        FROM otlp_trace
        WHERE state = 'staging'
          AND run_span_at IS NOT NULL
          AND (
            (declared_spans IS NOT NULL AND span_count >= declared_spans)
            OR run_span_at <= now() + '1 millisecond'::interval - ${interval(options.graceMs)}::interval
          )
        ORDER BY run_span_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      `
      if (!trace) return null

      const spans = await tx.$queryRaw<{ resource: string; span: unknown }[]>`
        SELECT resource, span FROM otlp_staged_span
        WHERE project_id = ${trace.projectId}::uuid AND trace_id = ${trace.traceId}
      `

      let run: AssembledRun
      try {
        run = build({ ...trace, spans })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await tx.$executeRaw`
          UPDATE otlp_trace
          SET state = 'failed', settled_at = now(), last_error = ${message}
          WHERE id = ${trace.id}::uuid
        `
        await tx.$executeRaw`
          DELETE FROM otlp_staged_span
          WHERE project_id = ${trace.projectId}::uuid AND trace_id = ${trace.traceId}
        `
        return {
          outcome: 'failed',
          projectId: trace.projectId,
          traceId: trace.traceId,
          spans: spans.length,
          error: message,
        }
      }

      const { jobId } = await enqueueParts(tx, trace, run.parts)
      await tx.$executeRaw`
        UPDATE otlp_trace
        SET state = 'assembled', job_id = ${jobId}::uuid, settled_at = now(),
            idempotency_key = ${run.idempotencyKey}
        WHERE id = ${trace.id}::uuid
      `
      return {
        outcome: 'assembled',
        projectId: trace.projectId,
        traceId: trace.traceId,
        spans: spans.length,
        jobId,
      }
    }, OTLP_TRANSACTION_LIMITS)
  }

  async expire(options: { expiryMs: number }): Promise<ExpiredTrace[]> {
    return this.prisma.$queryRaw<ExpiredTrace[]>`
      WITH expired AS (
        UPDATE otlp_trace
        SET state = 'expired', settled_at = now()
        WHERE state = 'staging'
          AND run_span_at IS NULL
          AND last_span_at <= now() + '1 millisecond'::interval - ${interval(options.expiryMs)}::interval
        RETURNING project_id, trace_id, span_count
      ),
      removed AS (
        DELETE FROM otlp_staged_span s
        USING expired e
        WHERE s.project_id = e.project_id AND s.trace_id = e.trace_id
        RETURNING 1
      )
      SELECT project_id AS "projectId", trace_id AS "traceId", span_count AS spans FROM expired
    `
  }

  async prune(options: { retainMs: number }): Promise<number> {
    const retain = interval(options.retainMs)
    const removed = await this.prisma.$executeRaw`
      DELETE FROM otlp_trace
      WHERE state = 'assembled'
        AND settled_at <= now() - ${retain}::interval
        AND late_spans = 0
        AND excess_spans = 0
        AND (declared_spans IS NULL OR span_count >= declared_spans)
    `
    await this.prisma.$executeRaw`
      DELETE FROM otlp_staged_span s
      USING otlp_trace t
      WHERE t.project_id = s.project_id
        AND t.trace_id = s.trace_id
        AND t.state = 'assembled'
        AND t.settled_at <= now() - ${retain}::interval
    `
    return removed
  }
}
