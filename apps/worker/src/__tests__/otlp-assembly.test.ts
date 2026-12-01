import { randomUUID } from 'node:crypto'

import { buildApp } from '@flakemetry/api/app'
import { RESOURCE_ATTR, SPAN_ATTR, SPAN_NAMES } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken, IngestionQueue } from '@flakemetry/db'
import { getIngestionHealth } from '@flakemetry/queries'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createWorker, type Worker } from '../runner'

type FastifyInstance = ReturnType<typeof buildApp>

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c'
const RUN_START = BigInt(Date.parse('2026-11-20T09:00:00.000Z')) * 1_000_000n
const MS = 1_000_000n

const s = (value: string) => ({ stringValue: value })
const i = (value: number) => ({ intValue: String(value) })
const nano = (ms: number) => String(RUN_START + BigInt(ms) * MS)
const spanId = (n: number) => n.toString(16).padStart(16, '0')

interface JsonSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes: { key: string; value: Record<string, string> }[]
  status: { code: number }
  events: { name: string; timeUnixNano: string; attributes: JsonSpan['attributes'] }[]
}

const runSpans = (cases: number, steps: number): JsonSpan[] => {
  const spans: JsonSpan[] = []
  let next = 1
  const runId = spanId(next++)
  let end = 0
  for (let index = 0; index < cases; index += 1) {
    const start = 10 + Math.floor(index / 2) * 40
    const caseId = spanId(next++)
    const failed = index % 89 === 7
    const retried = index % 89 === 8
    for (let step = 0; step < steps; step += 1) {
      spans.push({
        traceId: TRACE_ID,
        spanId: spanId(next++),
        parentSpanId: caseId,
        name: step === 1 ? 'GET /api/orders' : SPAN_NAMES.step,
        startTimeUnixNano: nano(start + 1 + step * 9),
        endTimeUnixNano: nano(start + 9 + step * 9),
        attributes: step === 1 ? [{ key: 'http.request.method', value: s('GET') }] : [],
        status: { code: 1 },
        events: [],
      })
    }
    spans.push({
      traceId: TRACE_ID,
      spanId: caseId,
      parentSpanId: runId,
      name: SPAN_NAMES.case,
      startTimeUnixNano: nano(start),
      endTimeUnixNano: nano(start + 30),
      attributes: [
        { key: SPAN_ATTR.fingerprint, value: s(`fp-${retried ? index - 1 : index}`) },
        { key: SPAN_ATTR.suite, value: s(`suite-${index % 12}`) },
        { key: SPAN_ATTR.title, value: s(`case ${retried ? index - 1 : index}`) },
        { key: SPAN_ATTR.filePath, value: s(`e2e/area-${index % 25}.spec.ts`) },
        { key: SPAN_ATTR.status, value: s(failed ? 'fail' : retried ? 'flaky' : 'pass') },
        { key: SPAN_ATTR.attempt, value: i(retried ? 2 : 1) },
        { key: SPAN_ATTR.durationMs, value: i(30) },
      ],
      status: { code: failed ? 2 : 1 },
      events: failed
        ? [
            {
              name: 'exception',
              timeUnixNano: nano(start + 29),
              attributes: [
                { key: 'exception.type', value: s('AssertionError') },
                { key: 'exception.message', value: s(`case ${index} expected 200, got 503`) },
                { key: 'exception.stacktrace', value: s(`at area-${index % 25}.spec.ts:${index}`) },
              ],
            },
          ]
        : [],
    })
    end = start + 30
  }
  spans.push({
    traceId: TRACE_ID,
    spanId: runId,
    name: SPAN_NAMES.run,
    startTimeUnixNano: nano(0),
    endTimeUnixNano: nano(end + 5),
    attributes: [],
    status: { code: 2 },
    events: [],
  })
  return spans
}

const exportOf = (spans: JsonSpan[], idempotencyKey: string) => ({
  resourceSpans: [
    {
      resource: {
        attributes: [
          { key: RESOURCE_ATTR.serviceName, value: s('orders-tests') },
          { key: RESOURCE_ATTR.project, value: s('acme/orders') },
          { key: RESOURCE_ATTR.commitSha, value: s('d00dfee') },
          { key: RESOURCE_ATTR.branch, value: s('main') },
          { key: RESOURCE_ATTR.ciProvider, value: s('github_actions') },
          { key: RESOURCE_ATTR.trigger, value: s('push') },
          { key: RESOURCE_ATTR.idempotencyKey, value: s(idempotencyKey) },
        ],
      },
      scopeSpans: [{ scope: { name: 'orders-tests' }, spans }],
    },
  ],
})

const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, index * size + size),
  )

const seedProject = async () => {
  const slug = `assembly-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(raw) },
  })
  return { raw, projectId: project.id }
}

const send = (app: FastifyInstance, token: string, body: unknown) =>
  app.inject({
    method: 'POST',
    url: '/v1/traces',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: body as Record<string, unknown>,
  })

const settle = async (worker: Worker) => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await worker.tick()
    const open = await prisma.otlpTrace.count({ where: { state: 'staging' } })
    const pending = await prisma.ingestionJob.count({ where: { status: 'pending' } })
    if (open === 0 && pending === 0) return
  }
}

const snapshot = async (projectId: string) => {
  const runs = await prisma.run.findMany({
    where: { projectId },
    omit: { id: true, orgId: true, projectId: true },
  })
  const executions = await prisma.testExecution.findMany({
    where: { projectId },
    orderBy: { ordinal: 'asc' },
    omit: { orgId: true, projectId: true, runId: true, testIdentityId: true },
    include: {
      identity: { select: { fingerprint: true, filePath: true, suite: true, title: true } },
      errorSignature: { select: { normalizedHash: true } },
    },
  })
  const ordinalOf = new Map(executions.map((execution) => [execution.id, execution.ordinal]))
  return {
    runs,
    executions: executions.map(({ id: _id, errorSignatureId: _sig, retryOf, ...rest }) => ({
      ...rest,
      retryOf: retryOf ? ordinalOf.get(retryOf) : null,
    })),
  }
}

describe.skipIf(!hasDb)('a run assembled from many OTLP exports', { timeout: 300_000 }, () => {
  let app: FastifyInstance
  let worker: Worker

  beforeAll(() => {
    app = buildApp({ prisma })
    worker = createWorker(prisma, new IngestionQueue(prisma), {
      provider: null,
      assembly: { graceMs: 0 },
    })
  })

  afterAll(async () => {
    await app.close()
    await prisma.$disconnect()
  })

  it('stores the same run, executions, retries and spans as one export of it', async () => {
    const spans = runSpans(300, 3)
    const whole = await seedProject()
    const split = await seedProject()

    expect((await send(app, whole.raw, exportOf(spans, 'orders-9000559-1'))).statusCode).toBe(200)
    const exports = chunk(spans, 128)
    const order = [...exports.keys()].reverse()
    order.splice(3, 0, order[1]!)
    for (const index of order) {
      const response = await send(app, split.raw, exportOf(exports[index]!, 'orders-9000559-1'))
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual({})
    }
    await settle(worker)

    const expected = await snapshot(whole.projectId)
    const stored = await snapshot(split.projectId)
    expect(exports.length).toBeGreaterThan(9)
    expect(expected.runs).toHaveLength(1)
    expect(expected.executions).toHaveLength(300)
    expect(expected.executions.filter((execution) => execution.retryOf !== null)).toHaveLength(4)
    expect(expected.executions.flatMap((execution) => execution.spans as unknown[])).toHaveLength(
      900,
    )
    expect(stored).toEqual(expected)
  })

  it('shows a trace whose run span never arrived in the ingestion health, not nowhere', async () => {
    const project = await seedProject()
    const spans = runSpans(20, 1).filter((span) => span.name !== SPAN_NAMES.run)
    await send(app, project.raw, exportOf(spans, 'orders-9000559-2'))
    const expiring = createWorker(prisma, new IngestionQueue(prisma), {
      provider: null,
      assembly: { graceMs: 0, expiryMs: 0 },
    })

    await expiring.tick()

    const health = await getIngestionHealth(prisma, project.projectId)
    expect(health.traces).toBe(1)
    expect(health.recentTraces).toMatchObject([
      {
        traceId: TRACE_ID,
        idempotencyKey: 'orders-9000559-2',
        state: 'expired',
        spans: 40,
        lateSpans: 0,
      },
    ])
    expect(await prisma.run.count({ where: { projectId: project.projectId } })).toBe(0)
  })

  it('assembles and stores a 5,000-case run sent as forty exports', async () => {
    const project = await seedProject()
    const spans = runSpans(5_000, 3)
    const exports = chunk(spans, 512)

    const stagingStarted = performance.now()
    for (const part of exports) {
      const response = await send(app, project.raw, exportOf(part, 'orders-9000559-3'))
      expect(response.statusCode).toBe(200)
    }
    const stagedMs = performance.now() - stagingStarted

    const settleStarted = performance.now()
    await settle(worker)
    const settledMs = performance.now() - settleStarted

    process.stdout.write(
      `otlp assembly: ${spans.length} spans in ${exports.length} exports staged in ${Math.round(stagedMs)} ms, assembled and processed in ${Math.round(settledMs)} ms\n`,
    )
    expect(exports).toHaveLength(40)
    expect(await prisma.testExecution.count({ where: { projectId: project.projectId } })).toBe(
      5_000,
    )
    const stored = await prisma.testExecution.findMany({
      where: { projectId: project.projectId },
      select: { spans: true },
    })
    expect(stored.flatMap((execution) => execution.spans as unknown[])).toHaveLength(15_000)
  })
})
