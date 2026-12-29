import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createPrismaClient } from '../index'
import {
  type AssembledRun,
  OtlpStaging,
  type ReceiveInput,
  type StagedSpanInput,
  type StagedTrace,
} from '../otlp-staging'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const TRACE = 'a'.repeat(32)
const GRACE = { graceMs: 15_000 }

const seedProject = async (slug = 'web') => {
  const org = await prisma.org.create({
    data: { name: 'Acme', slug: `acme-${slug}-${Date.now()}-${Math.random()}` },
  })
  const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug } })
  return { orgId: org.id, projectId: project.id }
}

const span = (id: number, run = false): StagedSpanInput => ({
  spanId: id.toString(16).padStart(16, '0'),
  resource: 'r1',
  span: { spanId: id.toString(16).padStart(16, '0'), name: run ? 'test.run' : 'test.case' },
  run,
})

const spans = (from: number, to: number): StagedSpanInput[] =>
  Array.from({ length: to - from }, (_, index) => span(from + index))

const input = (
  tenant: { orgId: string; projectId: string },
  parts: StagedSpanInput[],
  extra: Partial<ReceiveInput> = {},
): ReceiveInput => ({
  ...tenant,
  traceId: TRACE,
  resources: { r1: [{ key: 'service.name', value: { stringValue: 'checkout' } }] },
  spans: parts,
  declaredSpans: null,
  idempotencyKey: 'otel-run-000001',
  whole: null,
  ...extra,
})

const build = (trace: StagedTrace): AssembledRun => {
  const idempotencyKey = `assembled-${trace.traceId.slice(0, 8)}`
  const spanIds = trace.spans.map((part) => (part.span as { spanId: string }).spanId).sort()
  return { idempotencyKey, parts: [{ idempotencyKey, payload: { executions: [], spanIds } }] }
}

const inParts = (idempotencyKey: string): AssembledRun => ({
  idempotencyKey,
  parts: ['part1', 'part2'].map((name) => ({
    idempotencyKey: `${idempotencyKey}-${name}`,
    payload: { executions: [] },
  })),
})

const backdate = async (column: 'run_span_at' | 'last_span_at' | 'settled_at', ms: number) => {
  await prisma.$executeRawUnsafe(
    `UPDATE otlp_trace SET ${column} = ${column} - ($1::text)::interval`,
    `${ms} milliseconds`,
  )
}

const traceRow = (projectId: string, traceId = TRACE) =>
  prisma.otlpTrace.findUniqueOrThrow({ where: { projectId_traceId: { projectId, traceId } } })

describe.skipIf(!hasDb)('OtlpStaging', () => {
  beforeEach(async () => {
    await prisma.otlpStagedSpan.deleteMany()
    await prisma.otlpTrace.deleteMany()
    await prisma.ingestionJob.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('stages the spans of a trace whose run span has not arrived, and a retry adds nothing', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)

    const first = await staging.receive(input(tenant, spans(1, 513)))
    const retried = await staging.receive(input(tenant, spans(1, 513)))

    expect(first).toEqual({ kind: 'staged', staged: 512, duplicates: 0, excess: 0 })
    expect(retried).toEqual({ kind: 'staged', staged: 0, duplicates: 512, excess: 0 })
    expect(await prisma.otlpStagedSpan.count({ where: { projectId: tenant.projectId } })).toBe(512)
    expect(await traceRow(tenant.projectId)).toMatchObject({
      state: 'staging',
      spanCount: 512,
      runSpanAt: null,
      idempotencyKey: 'otel-run-000001',
    })
    expect(await staging.assembleNext(build, { graceMs: 0 })).toBeNull()
    expect(await staging.stagedSpans()).toBe(512)
  })

  it('stages no credential from an exception event', async () => {
    const tenant = await seedProject()
    const part = span(1)
    const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })
    const exception = (message: string, stacktrace: string) => ({
      name: 'exception',
      attributes: [
        attribute('exception.type', 'Error'),
        attribute('exception.message', message),
        attribute('exception.stacktrace', stacktrace),
      ],
    })
    const other = { name: 'log', attributes: [attribute('note', 'kept as it is')] }

    await new OtlpStaging(prisma).receive(
      input(tenant, [
        {
          ...part,
          span: {
            spanId: part.spanId,
            name: 'test.case',
            events: [exception('token=abcdef123456', 'at Bearer abcdef1234567890'), other],
          },
        },
      ]),
    )

    const staged = await prisma.otlpStagedSpan.findFirstOrThrow()
    expect(staged.span).toEqual({
      spanId: part.spanId,
      name: 'test.case',
      events: [exception('token=[REDACTED]', 'at Bearer [REDACTED_TOKEN]'), other],
    })
  })

  it('stages no credential from the name of a span, an attribute or a resource', async () => {
    const tenant = await seedProject()
    const part = span(1)
    const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } })
    const received = (url: string, password: string, command: string): ReceiveInput =>
      input(
        tenant,
        [
          {
            ...part,
            span: {
              spanId: part.spanId,
              name: `GET ${url}`,
              attributes: [
                attribute('test.title', 'logs in with password=wrong'),
                attribute('url.full', url),
                attribute('db.password', password),
              ],
            },
          },
        ],
        { resources: { r1: [attribute('process.command_line', command)] } },
      )
    const scrubbed = received(
      'https://[REDACTED]@api.test/',
      '[REDACTED]',
      'node a.js --token [REDACTED]',
    )

    await new OtlpStaging(prisma).receive(
      received('https://bob:hunter2@api.test/', 'correct horse', 'node a.js --token hunter2'),
    )

    const staged = await prisma.otlpStagedSpan.findFirstOrThrow()
    expect(staged.span).toEqual(scrubbed.spans[0]!.span)
    expect((await traceRow(tenant.projectId)).resources).toEqual(scrubbed.resources)
  })

  it('assembles every staged span once the grace period after the run span has passed', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)

    await staging.receive(input(tenant, [span(9, true), ...spans(5, 9)]))
    await staging.receive(input(tenant, spans(1, 5)))

    expect(await staging.assembleNext(build, GRACE)).toBeNull()
    await backdate('run_span_at', 15_001)
    const result = await staging.assembleNext(build, GRACE)

    expect(result).toMatchObject({ outcome: 'assembled', projectId: tenant.projectId, spans: 9 })
    const job = await prisma.ingestionJob.findFirstOrThrow({
      where: { projectId: tenant.projectId },
    })
    expect(job.idempotencyKey).toBe('assembled-aaaaaaaa')
    expect((job.payload as { spanIds: string[] }).spanIds).toEqual(
      spans(1, 10).map((part) => part.spanId),
    )
    expect(await traceRow(tenant.projectId)).toMatchObject({ state: 'assembled', jobId: job.id })
    expect(await staging.assembleNext(build, { graceMs: 0 })).toBeNull()
    expect(await staging.stagedSpans()).toBe(0)
  })

  it('assembles without waiting once the run has the spans it declared', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)

    await staging.receive(input(tenant, spans(1, 4), { declaredSpans: 4 }))
    expect(await staging.assembleNext(build, GRACE)).toBeNull()
    await staging.receive(input(tenant, [span(4, true)], { declaredSpans: 4 }))

    expect(await staging.assembleNext(build, GRACE)).toMatchObject({
      outcome: 'assembled',
      spans: 4,
    })
  })

  it('counts a span that arrives after assembly as late and a repeat of a staged one as not', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)
    await staging.receive(input(tenant, [span(3, true), ...spans(1, 3)]))
    await staging.assembleNext(build, { graceMs: 0 })

    const outcome = await staging.receive(input(tenant, [...spans(1, 3), span(7), span(8)]))

    expect(outcome).toEqual({ kind: 'late', late: 2, duplicates: 2, state: 'assembled' })
    expect(await traceRow(tenant.projectId)).toMatchObject({ lateSpans: 2 })
    expect(await prisma.ingestionJob.count()).toBe(1)
  })

  it('enqueues a run that arrives whole at once, and a repeat of it as the same job', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)
    const whole = {
      idempotencyKey: 'whole-run-01',
      parts: [{ idempotencyKey: 'whole-run-01', payload: { executions: [] } }],
    }
    const parts = [span(3, true), ...spans(1, 3)]

    const first = await staging.receive(input(tenant, parts, { declaredSpans: 3, whole }))
    const again = await staging.receive(input(tenant, parts, { declaredSpans: 3, whole }))

    expect(first).toMatchObject({ kind: 'enqueued', deduplicated: false })
    expect(again).toMatchObject({ kind: 'enqueued', deduplicated: true })
    expect(await prisma.ingestionJob.count()).toBe(1)
    expect(await prisma.otlpStagedSpan.count()).toBe(0)
    expect(await traceRow(tenant.projectId)).toMatchObject({
      state: 'assembled',
      spanCount: 3,
      declaredSpans: 3,
    })
    expect(await staging.receive(input(tenant, [span(5)]))).toMatchObject({ kind: 'late', late: 1 })
  })

  it('enqueues every part of a run that is stored in parts, once', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)
    const whole = inParts('whole-run-02')
    const parts = [span(3, true), ...spans(1, 3)]
    const keys = async () =>
      (await prisma.ingestionJob.findMany({ orderBy: { idempotencyKey: 'asc' } })).map(
        ({ idempotencyKey }) => idempotencyKey,
      )

    const first = await staging.receive(input(tenant, parts, { declaredSpans: 3, whole }))
    const again = await staging.receive(input(tenant, parts, { declaredSpans: 3, whole }))
    expect([first, again]).toMatchObject([{ deduplicated: false }, { deduplicated: true }])
    expect(await keys()).toEqual(['whole-run-02-part1', 'whole-run-02-part2'])

    const other = await seedProject('other')
    await staging.receive(input(other, [span(3, true), span(1)]))
    expect(await staging.assembleNext(() => inParts('held-run-02'), { graceMs: 0 })).toMatchObject({
      outcome: 'assembled',
    })
    expect(await keys()).toEqual([
      'held-run-02-part1',
      'held-run-02-part2',
      'whole-run-02-part1',
      'whole-run-02-part2',
    ])
    expect(await traceRow(other.projectId)).toMatchObject({ idempotencyKey: 'held-run-02' })
  })

  it('keeps a trace id seen in two projects as two traces and two runs', async () => {
    const mine = await seedProject('mine')
    const theirs = await seedProject('theirs')
    const staging = new OtlpStaging(prisma)

    await staging.receive(input(mine, [span(3, true), ...spans(1, 3)]))
    await staging.receive(input(theirs, [span(3, true), span(1)]))
    await staging.assembleNext(build, { graceMs: 0 })
    await staging.assembleNext(build, { graceMs: 0 })

    expect(await prisma.otlpTrace.count({ where: { traceId: TRACE } })).toBe(2)
    const jobs = await prisma.ingestionJob.findMany({ orderBy: { createdAt: 'asc' } })
    const ids = (projectId: string) =>
      (jobs.find((job) => job.projectId === projectId)?.payload as { spanIds: string[] }).spanIds
    expect(ids(mine.projectId)).toHaveLength(3)
    expect(ids(theirs.projectId)).toHaveLength(2)
  })

  it('expires a trace whose run span never arrived, and counts what comes after as late', async () => {
    const tenant = await seedProject()
    const quiet = await seedProject('quiet')
    const staging = new OtlpStaging(prisma)
    await staging.receive(input(tenant, spans(1, 6)))
    await backdate('last_span_at', 3_600_001)
    await staging.receive(input(quiet, spans(1, 2)))

    const expired = await staging.expire({ expiryMs: 3_600_000 })

    expect(expired).toEqual([{ projectId: tenant.projectId, traceId: TRACE, spans: 5 }])
    expect(await traceRow(tenant.projectId)).toMatchObject({ state: 'expired', spanCount: 5 })
    expect(await traceRow(quiet.projectId)).toMatchObject({ state: 'staging' })
    expect(await prisma.otlpStagedSpan.count({ where: { projectId: tenant.projectId } })).toBe(0)
    expect(await staging.receive(input(tenant, [span(9, true)]))).toEqual({
      kind: 'late',
      late: 1,
      duplicates: 0,
      state: 'expired',
    })
  })

  it('does not expire a trace whose run span has arrived, however long ago', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)
    await staging.receive(input(tenant, [span(2, true), span(1)]))
    await backdate('last_span_at', 7_200_000)

    expect(await staging.expire({ expiryMs: 3_600_000 })).toEqual([])
  })

  it('marks a trace that cannot be assembled as failed with the reason, and drops its spans', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)
    await staging.receive(input(tenant, [span(2, true), span(1)]))

    const result = await staging.assembleNext(
      () => {
        throw new Error('test.case span missing required attributes')
      },
      { graceMs: 0 },
    )

    expect(result).toMatchObject({ outcome: 'failed', spans: 2 })
    expect(await traceRow(tenant.projectId)).toMatchObject({
      state: 'failed',
      lastError: 'test.case span missing required attributes',
    })
    expect(await prisma.otlpStagedSpan.count()).toBe(0)
    expect(await prisma.ingestionJob.count()).toBe(0)
  })

  it('prunes an assembled trace after the retention, but keeps one that is missing spans', async () => {
    const clean = await seedProject('clean')
    const short = await seedProject('short')
    const staging = new OtlpStaging(prisma)
    await staging.receive(input(clean, [span(2, true), span(1)]))
    await staging.receive(input(short, [span(2, true), span(1)], { declaredSpans: 5 }))
    await staging.assembleNext(build, { graceMs: 0 })
    await staging.assembleNext(build, { graceMs: 0 })

    expect(await staging.prune({ retainMs: 60_000 })).toBe(0)
    await backdate('settled_at', 60_001)
    expect(await staging.prune({ retainMs: 60_000 })).toBe(1)

    expect(await prisma.otlpTrace.findMany({ select: { projectId: true } })).toEqual([
      { projectId: short.projectId },
    ])
    expect(await prisma.otlpStagedSpan.count()).toBe(0)
  })

  it('stops staging a trace at its limit but still takes its run span', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma, { maxSpansPerTrace: 10 })
    await staging.receive(input(tenant, spans(1, 11)))

    const outcome = await staging.receive(input(tenant, [span(30, true), ...spans(9, 14)]))

    expect(outcome).toEqual({ kind: 'staged', staged: 1, duplicates: 0, excess: 3 })
    expect(await traceRow(tenant.projectId)).toMatchObject({ spanCount: 11, excessSpans: 3 })
    expect(await staging.assembleNext(build, { graceMs: 0 })).toMatchObject({ spans: 11 })
  })

  it('loses no span when exports of one trace arrive at the same time', async () => {
    const tenant = await seedProject()
    const staging = new OtlpStaging(prisma)

    await Promise.all(
      Array.from({ length: 8 }, (_, batch) =>
        staging.receive(input(tenant, spans(batch * 50, batch * 50 + 60))),
      ),
    )

    expect(await traceRow(tenant.projectId)).toMatchObject({ spanCount: 410 })
    expect(await prisma.otlpStagedSpan.count()).toBe(410)
  })
})
