import { randomInt, randomUUID } from 'node:crypto'

import { buildApp } from '@flakemetry/api/app'
import {
  type IngestRunBatch,
  type JsonRecord,
  otlpTraceRequestSchema,
  RESOURCE_ATTR,
  SPAN_ATTR,
  SPAN_NAMES,
} from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken, IngestionQueue } from '@flakemetry/db'
import { TestRunRecorder } from '@flakemetry/sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createWorker, type Worker } from '../runner'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const LONGEST_MS = 2 ** 31 - 1
const START = Date.parse('2026-11-20T09:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000
const nano = (ms: number): string => (BigInt(ms) * 1_000_000n).toString()

const noise = (length: number): string =>
  Array.from({ length }, () => String.fromCharCode(97 + randomInt(26))).join('')

const nested = (levels: number): JsonRecord =>
  levels === 1 ? { value: 1 } : { value: nested(levels - 1) }

const recorded = (): IngestRunBatch => {
  const recorder = new TestRunRecorder({
    project: 'acme/web',
    commitSha: 'a1b2c3d',
    branch: 'main',
    ciProvider: 'github_actions',
    trigger: 'push',
  })
  recorder.startRun(new Date(START))
  recorder.record({
    filePath: 'e2e/cart.spec.ts',
    suite: 'cart',
    title: 'adds an item',
    status: 'pass',
    startedAt: new Date(START),
    durationMs: 1200,
  })
  recorder.finishRun('passed', new Date(START + 5000))
  return recorder.toIngestBatch(`storable-${randomUUID()}`)
}

interface Trace {
  run: number
  test: number
  step?: number
  stepName?: string
  start?: number
  resource?: Record<string, string>
}

const trace = ({
  run,
  test,
  step = 1,
  stepName = 'click',
  start = START,
  resource = {},
}: Trace) => {
  const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } })
  const key = randomUUID().replaceAll('-', '')
  const span = (id: string, name: string, lastedMs: number, attributes: object[] = []) => ({
    traceId: key,
    spanId: id.repeat(16),
    name,
    startTimeUnixNano: nano(start),
    endTimeUnixNano: nano(start + lastedMs),
    attributes,
  })
  return otlpTraceRequestSchema.parse({
    resourceSpans: [
      {
        resource: {
          attributes: [
            attribute(RESOURCE_ATTR.project, 'acme/web'),
            attribute(RESOURCE_ATTR.commitSha, 'a1b2c3d'),
            attribute(RESOURCE_ATTR.branch, 'main'),
            attribute(RESOURCE_ATTR.ciProvider, 'other'),
            attribute(RESOURCE_ATTR.trigger, 'push'),
            ...Object.entries(resource).map(([name, value]) => attribute(name, value)),
          ],
        },
        scopeSpans: [
          {
            spans: [
              span('a', SPAN_NAMES.run, run),
              {
                ...span('b', SPAN_NAMES.case, test, [
                  attribute(SPAN_ATTR.fingerprint, 'f1'),
                  attribute(SPAN_ATTR.title, 'adds an item'),
                  attribute(SPAN_ATTR.filePath, 'e2e/cart.spec.ts'),
                  attribute(SPAN_ATTR.status, 'pass'),
                ]),
                parentSpanId: 'a'.repeat(16),
              },
              { ...span('c', stepName, step), parentSpanId: 'b'.repeat(16) },
            ],
          },
        ],
      },
    ],
  })
}

describe.skipIf(!hasDb)('a run the API has accepted', () => {
  const app = buildApp({
    prisma,
    plugins: [
      {
        apiVersion: 1,
        name: 'seconds',
        parse: (content) => ({
          startedAt: null,
          executions: [
            {
              filePath: 'tap',
              suite: '',
              title: 'adds',
              status: 'pass',
              durationMs: Number(content),
            },
          ],
        }),
      },
    ],
  })
  let worker: Worker

  beforeAll(() => {
    worker = createWorker(prisma, new IngestionQueue(prisma), {
      provider: null,
      assembly: { graceMs: 0 },
    })
  })

  afterAll(async () => {
    await app.close()
    await prisma.$disconnect()
  })

  const post = async (url: string, payload: object) => {
    const slug = `storable-${randomUUID().slice(0, 8)}`
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    const token = generateToken()
    await prisma.ingestToken.create({
      data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(token) },
    })
    const response = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}` },
      payload,
    })
    const stored = async () => {
      for (let tick = 0; tick < 20; tick += 1) {
        await worker.tick()
        const run = await prisma.run.findFirst({
          where: { projectId: project.id },
          include: { executions: true },
        })
        if (run) return run
      }
      const job = await prisma.ingestionJob.findFirst({ where: { projectId: project.id } })
      throw new Error(`not stored: ${job?.lastError ?? 'no job'}`)
    }
    return { status: response.statusCode, body: response.json() as unknown, stored }
  }

  const changed = (change: (batch: IngestRunBatch) => void): IngestRunBatch => {
    const batch = recorded()
    change(batch)
    return batch
  }

  const LIMITS: {
    what: string
    path: string
    most: (batch: IngestRunBatch) => void
    over: (batch: IngestRunBatch) => void
  }[] = [
    {
      what: 'the duration of a test',
      path: 'executions.0.durationMs',
      most: ({ executions }) => (executions[0]!.durationMs = LONGEST_MS),
      over: ({ executions }) => (executions[0]!.durationMs = LONGEST_MS + 1),
    },
    {
      what: 'the time from the start of a run to its end',
      path: 'run.finishedAt',
      most: ({ run }) => (run.finishedAt = new Date(START + LONGEST_MS)),
      over: ({ run }) => (run.finishedAt = new Date(START + LONGEST_MS + 1)),
    },
    {
      what: 'the number of an attempt',
      path: 'executions.0.attempt',
      most: ({ executions }) => (executions[0]!.attempt = LONGEST_MS),
      over: ({ executions }) => (executions[0]!.attempt = LONGEST_MS + 1),
    },
    {
      what: 'the number of a pull request',
      path: 'resource.prNumber',
      most: ({ resource }) => (resource.prNumber = LONGEST_MS),
      over: ({ resource }) => (resource.prNumber = LONGEST_MS + 1),
    },
    {
      what: 'the number of a shard',
      path: 'resource.shardIndex',
      most: ({ resource }) => (resource.shardIndex = LONGEST_MS),
      over: ({ resource }) => (resource.shardIndex = LONGEST_MS + 1),
    },
    {
      what: 'the number of shards',
      path: 'resource.shardTotal',
      most: ({ resource }) => (resource.shardTotal = LONGEST_MS),
      over: ({ resource }) => (resource.shardTotal = LONGEST_MS + 1),
    },
    {
      what: 'the first day of a run',
      path: 'run.startedAt',
      most: ({ run }) => {
        run.startedAt = new Date('2000-01-01T00:00:00.000Z')
        run.finishedAt = undefined
      },
      over: ({ run }) => {
        run.startedAt = new Date('1999-12-31T23:59:59.999Z')
        run.finishedAt = undefined
      },
    },
    {
      what: 'the last day of a test',
      path: 'executions.0.startedAt',
      most: ({ executions }) => (executions[0]!.startedAt = new Date(Date.now() + DAY_MS)),
      over: ({ executions }) =>
        (executions[0]!.startedAt = new Date(Date.now() + DAY_MS + 60 * 1000)),
    },
    {
      what: 'the depth of a parameter',
      path: 'executions.0.params',
      most: ({ executions }) => (executions[0]!.params = nested(200)),
      over: ({ executions }) => (executions[0]!.params = nested(201)),
    },
  ]

  it.each(LIMITS)(
    'can be stored up to the limit of $what, and is refused over it',
    async (limit) => {
      const accepted = await post('/v1/ingest', changed(limit.most))
      expect(accepted.status).toBe(202)
      expect((await accepted.stored()).executions).toHaveLength(1)

      const refused = await post('/v1/ingest', changed(limit.over))
      expect(refused.status).toBe(400)
      expect(refused.body).toEqual({
        error: 'invalid_payload',
        issues: [{ path: limit.path, message: expect.stringContaining('at most') }],
      })
    },
  )

  it('is stored over OTLP with a step that has no name', async () => {
    const accepted = await post('/v1/traces', trace({ run: 5000, test: 1200, stepName: '' }))
    expect(accepted.status).toBe(200)
    expect((await accepted.stored()).executions[0]?.spans).toMatchObject([{ name: '(no name)' }])
  })

  it('can be stored over OTLP up to the same limit, whatever its steps took', async () => {
    const accepted = await post(
      '/v1/traces',
      trace({ run: LONGEST_MS, test: LONGEST_MS, step: LONGEST_MS + 1 }),
    )
    expect(accepted).toMatchObject({ status: 200, body: {} })
    expect(await accepted.stored()).toMatchObject({
      durationMs: LONGEST_MS,
      executions: [{ durationMs: LONGEST_MS }],
    })
  })

  it.each<{ what: string; sent: Trace; names: RegExp }>([
    {
      what: 'a test that took too long',
      sent: { run: 5000, test: LONGEST_MS + 1 },
      names: /test\.case span b+: durationMs: .*at most/,
    },
    {
      what: 'a run that took too long',
      sent: { run: LONGEST_MS + 1, test: 1200 },
      names: /test\.run span a+: finishedAt: .*at most/,
    },
    {
      what: 'a run in a year that cannot be real',
      sent: { run: 5000, test: 1200, start: Date.parse('0001-01-01T00:00:00Z') },
      names: /test\.(run|case) span [ab]+: startedAt: .*2000 or later/,
    },
    {
      what: 'a number over the limit',
      sent: { run: 5000, test: 1200, resource: { [RESOURCE_ATTR.prNumber]: '2147483648' } },
      names: /^run resource: prNumber: .*at most/,
    },
    {
      what: 'a contract version that is not one',
      sent: { run: 5000, test: 1200, resource: { [RESOURCE_ATTR.contractVersion]: 'next' } },
      names: /^contract version: /,
    },
  ])('is refused over OTLP for $what, with the place it is in', async ({ sent, names }) => {
    const refused = await post('/v1/traces', trace(sent))

    expect(refused.status).toBe(400)
    expect(refused.body).toEqual({
      partialSuccess: { rejectedSpans: '0', errorMessage: expect.stringMatching(names) },
    })
  })

  it.each([
    {
      what: 'a start',
      change: { startTimeUnixNano: 'soon' },
      says: 'startTimeUnixNano: not a time',
    },
    {
      what: 'an end',
      change: { endTimeUnixNano: 'later' },
      says: 'endTimeUnixNano: not a time',
    },
    {
      what: 'a number',
      change: { attributes: [{ key: 'http.status', value: { intValue: 'ok' } }] },
      says: 'attributes.0.value.intValue: not a number',
    },
  ])('is refused over OTLP for $what in a step that cannot be read', async ({ change, says }) => {
    const request = trace({ run: 5000, test: 1200 })
    const { spans } = request.resourceSpans[0]!.scopeSpans[0]!
    Object.assign(spans[2]!, change)

    const refused = await post('/v1/traces', request)

    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({
      partialSuccess: {
        errorMessage: expect.stringContaining(
          `malformed OTLP payload: resourceSpans.0.scopeSpans.0.spans.2.${says}`,
        ),
      },
    })
  })

  it('refuses what a plugin read when it cannot be stored', async () => {
    const { resource } = recorded()
    const content = (durationMs: number) => ({
      idempotencyKey: `storable-${randomUUID()}`,
      resource,
      content: String(durationMs),
    })

    const accepted = await post('/v1/ingest/plugin/seconds', content(LONGEST_MS))
    expect(accepted.status).toBe(202)
    expect((await accepted.stored()).durationMs).toBe(LONGEST_MS)
    expect(await post('/v1/ingest/plugin/seconds', content(LONGEST_MS + 1))).toMatchObject({
      status: 422,
      body: { error: 'invalid_plugin_output', issues: [{ path: 'executions.0.durationMs' }] },
    })
  })

  it('is stored when its dates were accepted by an API with another clock or an older version', async () => {
    const slug = `storable-${randomUUID().slice(0, 8)}`
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    const ahead = new Date(Date.now() + DAY_MS + 60 * 60 * 1000)
    const batch = changed(({ run, executions }) => {
      run.startedAt = ahead
      run.finishedAt = undefined
      executions[0]!.startedAt = new Date('1970-01-01T00:00:07.000Z')
    })
    await new IngestionQueue(prisma).enqueue({
      orgId: org.id,
      projectId: project.id,
      idempotencyKey: batch.idempotencyKey,
      payload: batch,
    })
    for (let tick = 0; tick < 5; tick += 1) await worker.tick()

    expect(
      await prisma.run.findFirst({
        where: { projectId: project.id },
        select: { startedAt: true, executions: { select: { startedAt: true } } },
      }),
    ).toEqual({ startedAt: ahead, executions: [{ startedAt: new Date(7000) }] })
  })

  it.each([
    { what: 'a word', message: noise(5000) },
    { what: 'several megabytes of hexadecimal digits', message: 'deadbeef'.repeat(900_000) },
  ])('is stored when its error has $what without a space', async ({ message }) => {
    const accepted = await post(
      '/v1/ingest',
      changed(({ executions }) => {
        Object.assign(executions[0]!, { status: 'fail', error: { message } })
      }),
    )
    expect(accepted.status).toBe(202)
    const [execution] = (await accepted.stored()).executions
    expect(execution?.errorSignatureId).not.toBeNull()
  })

  it.each(['0001-01-01T00:00:00', '1970-01-01T00:00:00', '2090-01-01T00:00:00Z'])(
    'dates a JUnit report of %s by its upload',
    async (timestamp) => {
      const before = Date.now()
      const accepted = await post('/v1/ingest/junit', {
        idempotencyKey: `storable-${randomUUID()}`,
        resource: recorded().resource,
        xml: `<testsuite name="s" timestamp="${timestamp}">
          <testcase classname="a" name="one" time="1.5"/>
        </testsuite>`,
      })

      expect(accepted.status).toBe(202)
      const run = await accepted.stored()
      expect(run.startedAt.getTime()).toBeGreaterThanOrEqual(before)
      expect(run.executions[0]?.startedAt).toEqual(run.startedAt)
      expect(await prisma.suiteDaily.count({ where: { projectId: run.projectId } })).toBe(1)
    },
  )

  it('takes the duration of an old JUnit report from its tests', async () => {
    const accepted = await post('/v1/ingest/junit', {
      idempotencyKey: `storable-${randomUUID()}`,
      resource: recorded().resource,
      xml: `<testsuite name="s" timestamp="2019-03-01T10:00:00Z">
        <testcase classname="a" name="one" time="1.5"/>
        <testcase classname="a" name="two" time="2"/>
      </testsuite>`,
    })

    expect(accepted.status).toBe(202)
    expect(await accepted.stored()).toMatchObject({
      startedAt: new Date('2019-03-01T10:00:00Z'),
      finishedAt: new Date('2019-03-01T10:00:03.500Z'),
      durationMs: 3500,
    })
  })
})
