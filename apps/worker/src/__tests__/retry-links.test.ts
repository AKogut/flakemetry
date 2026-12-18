import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'

import { buildApp } from '@flakemetry/api/app'
import type { IngestRunBatch, OtlpTraceRequest } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken, IngestionQueue } from '@flakemetry/db'
import { IngestClient, TestRunRecorder } from '@flakemetry/sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createWorker, type Worker } from '../runner'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const at = (seconds: number) => new Date(Date.parse('2026-11-20T09:00:00.000Z') + seconds * 1000)

interface Attempt {
  title: string
  from: number
  to: number
  attempt?: number
  retryOfIndex?: number
  status?: 'fail' | 'pass' | 'flaky'
}

const OVERLAPPING: Attempt[] = [
  { title: 'quick', from: 5, to: 5.5, status: 'fail' },
  { title: 'slow', from: 1, to: 5.8 },
  { title: 'quick', from: 6, to: 6.4, attempt: 2, retryOfIndex: 0, status: 'fail' },
  { title: 'repeated', from: 2, to: 6.5, status: 'fail' },
  { title: 'repeated', from: 3, to: 6.6, status: 'fail' },
  { title: 'repeated', from: 2.5, to: 6.7 },
  { title: 'quick', from: 6.5, to: 7, attempt: 3, retryOfIndex: 0, status: 'flaky' },
  { title: 'slowest', from: 0, to: 8 },
  { title: 'repeated', from: 7, to: 8.2, attempt: 2, retryOfIndex: 4, status: 'flaky' },
  { title: 'repeated', from: 7.1, to: 8.3, attempt: 2, retryOfIndex: 3, status: 'flaky' },
]

const RECORDED_AFTER_LATER_ENDS: Attempt[] = [
  { title: 'repeated', from: 2, to: 6.6, status: 'fail' },
  { title: 'repeated', from: 3, to: 6.5, status: 'fail' },
  { title: 'repeated', from: 7, to: 8.2, attempt: 2, retryOfIndex: 1, status: 'flaky' },
  { title: 'repeated', from: 7.1, to: 8.3, attempt: 2, retryOfIndex: 0, status: 'flaky' },
]

const batchOf = (attempts: readonly Attempt[]): IngestRunBatch => {
  const recorder = new TestRunRecorder({
    project: 'acme/web',
    commitSha: 'a1b2c3d',
    branch: 'main',
    ciProvider: 'github_actions',
    trigger: 'push',
  })
  recorder.startRun(at(0))
  for (const { title, from, to, attempt = 1, retryOfIndex, status = 'pass' } of attempts) {
    recorder.record({
      filePath: 'e2e/parallel.spec.ts',
      suite: 'parallel',
      title,
      status,
      attempt,
      retryOfIndex,
      startedAt: at(from),
      durationMs: Math.round((to - from) * 1000),
      error: status === 'fail' ? { message: `${title} failed` } : null,
    })
  }
  recorder.finishRun('passed', at(9))
  return recorder.toIngestBatch(`retry-links-${randomUUID()}`)
}

const withoutIndexes = (request: OtlpTraceRequest): OtlpTraceRequest => ({
  resourceSpans: request.resourceSpans.map((resourceSpan) => ({
    ...resourceSpan,
    scopeSpans: resourceSpan.scopeSpans.map(({ spans }) => ({
      spans: spans.map((span) => ({
        ...span,
        attributes: span.attributes.filter(({ key }) => key !== 'test.index'),
      })),
    })),
  })),
})

const oneRequestPerSpan = (request: OtlpTraceRequest): OtlpTraceRequest[] =>
  request.resourceSpans.flatMap(({ resource, scopeSpans }) =>
    scopeSpans.flatMap(({ spans }) =>
      spans.map((span) => ({ resourceSpans: [{ resource, scopeSpans: [{ spans: [span] }] }] })),
    ),
  )

describe.skipIf(!hasDb)('the links of retries in a run of parallel tests', () => {
  const app = buildApp({ prisma })
  let endpoint: string
  let worker: Worker

  beforeAll(async () => {
    await app.listen({ host: '127.0.0.1', port: 0 })
    endpoint = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    worker = createWorker(prisma, new IngestionQueue(prisma), {
      provider: null,
      assembly: { graceMs: 0 },
    })
  })

  afterAll(async () => {
    await app.close()
    await prisma.$disconnect()
  })

  const seedProject = async () => {
    const slug = `retries-${randomUUID().slice(0, 8)}`
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    const token = generateToken()
    await prisma.ingestToken.create({
      data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(token) },
    })
    return { token, projectId: project.id }
  }

  const deliver = async (
    batch: IngestRunBatch,
    transport: 'otlp' | 'json',
    requestsOf: (request: OtlpTraceRequest) => OtlpTraceRequest[] = (request) => [request],
  ) => {
    const { token, projectId } = await seedProject()
    const fetchImpl: typeof fetch = async (url, init) => {
      if (transport === 'json') return fetch(url, init)
      const sent = JSON.parse(String(init?.body)) as OtlpTraceRequest
      let response = new Response()
      for (const request of requestsOf(sent)) {
        response = await fetch(url, { ...init, body: JSON.stringify(request) })
        expect(await response.clone().json()).toEqual({})
      }
      return response
    }
    const result = await new IngestClient({ endpoint, token, transport, fetchImpl }).send(batch)
    expect(result).toMatchObject({ ok: true })
    expect(result.otlpError).toBeUndefined()

    for (let tick = 0; tick < 20; tick += 1) {
      await worker.tick()
      if ((await prisma.run.count({ where: { projectId } })) > 0) break
    }
    const stored = await prisma.testExecution.findMany({
      where: { projectId },
      include: { identity: { select: { title: true } } },
    })
    expect(stored).toHaveLength(batch.executions.length)
    const nameOf = (id: string | null) => {
      const execution = stored.find((candidate) => candidate.id === id)
      return execution
        ? `${execution.identity.title} at ${execution.startedAt.toISOString()}`
        : null
    }
    return Object.fromEntries(stored.map(({ id, retryOf }) => [nameOf(id), nameOf(retryOf)]))
  }

  it('are the same over both transports', async () => {
    const batch = batchOf(OVERLAPPING)
    const expected = await deliver(batch, 'json')

    expect(Object.values(expected).filter(Boolean)).toHaveLength(4)
    expect(await deliver(batch, 'otlp')).toEqual(expected)
  })

  it('follow the order the reporter recorded, also when the tests ended in another', async () => {
    const batch = batchOf(RECORDED_AFTER_LATER_ENDS)
    const expected = await deliver(batch, 'json')

    expect(Object.values(expected).filter(Boolean)).toHaveLength(2)
    expect(await deliver(batch, 'otlp')).toEqual(expected)
  })

  it('are the same when the run arrives in pieces and backwards', async () => {
    const batch = batchOf(OVERLAPPING)
    const expected = await deliver(batch, 'json')

    expect(await deliver(batch, 'otlp', (request) => oneRequestPerSpan(request).reverse())).toEqual(
      expected,
    )
  })

  it('are the same from a reporter that sends only the index', async () => {
    const batch = batchOf(OVERLAPPING)
    const expected = await deliver(batch, 'json')

    expect(await deliver(batch, 'otlp', (request) => [withoutIndexes(request)])).toEqual(expected)
    expect(
      await deliver(batch, 'otlp', (request) =>
        oneRequestPerSpan(withoutIndexes(request)).reverse(),
      ),
    ).toEqual(expected)
  })
})
