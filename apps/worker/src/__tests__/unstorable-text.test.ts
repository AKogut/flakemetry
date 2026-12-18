import { randomUUID } from 'node:crypto'

import { buildApp } from '@flakemetry/api/app'
import { OTLP_CONTENT_TYPES, RESOURCE_ATTR, SPAN_ATTR, SPAN_NAMES } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken, IngestionQueue } from '@flakemetry/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createWorker, type Worker } from '../runner'

type FastifyInstance = ReturnType<typeof buildApp>

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const STARTED_AT = '2026-12-10T09:00:00.000Z'
const START_NANOS = BigInt(Date.parse(STARTED_AT)) * 1_000_000n
const REPLACED = '\ufffd'

const CHARACTERS: [kind: string, character: string][] = [
  ['a NUL', '\0'],
  ['the first half of a surrogate pair', '\ud83d'],
  ['the second half of a surrogate pair', '\ude00'],
]

const textsWith = (character: string) => ({
  branch: `binary${character}format`,
  title: `reads ${character} from a header 😀`,
  message: `expected 1, got ${character}${character}`,
  stack: `Error: got ${character}\n    at read (src/header.ts:12:5)`,
  params: { [`case${character}`]: `value${character}` },
  step: `read ${character}`,
  attributes: { [`header${character}`]: `byte ${character}` },
  stepMessage: `stopped at ${character}`,
})

type Texts = ReturnType<typeof textsWith>

const batchOf = (texts: Texts, idempotencyKey: string) => ({
  contractVersion: '0.1.0',
  idempotencyKey,
  resource: {
    ciProvider: 'github_actions',
    commitSha: 'd00dfee',
    branch: texts.branch,
    trigger: 'push',
  },
  run: { status: 'failed', startedAt: STARTED_AT },
  executions: [
    {
      filePath: 'src/header.test.ts',
      suite: 'header',
      title: texts.title,
      params: texts.params,
      status: 'fail',
      startedAt: STARTED_AT,
      durationMs: 5,
      error: { type: 'Error', message: texts.message, stack: texts.stack },
      spans: [
        {
          spanId: 'step-1',
          name: texts.step,
          kind: 'step',
          status: 'error',
          startedAt: STARTED_AT,
          durationMs: 1,
          attributes: texts.attributes,
          error: { type: 'Error', message: texts.stepMessage },
        },
      ],
    },
  ],
})

type Attribute = { key: string; value: { stringValue: string } }

interface Span {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes: Attribute[]
  status: { code: number }
  events: { name: string; timeUnixNano: string; attributes: Attribute[] }[]
}

const attributesOf = (values: Record<string, string>): Attribute[] =>
  Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }))

const spansOf = (texts: Texts, traceId: string): Span[] => {
  const at = (ms: number) => String(START_NANOS + BigInt(ms) * 1_000_000n)
  const exception = (message: string, stack: string) => ({
    name: 'exception',
    timeUnixNano: at(4),
    attributes: attributesOf({
      'exception.type': 'Error',
      'exception.message': message,
      'exception.stacktrace': stack,
    }),
  })
  const timed = { startTimeUnixNano: at(0), endTimeUnixNano: at(5), status: { code: 2 } }
  return [
    {
      ...timed,
      traceId,
      spanId: '0000000000000003',
      parentSpanId: '0000000000000002',
      name: texts.step,
      attributes: attributesOf(texts.attributes),
      events: [exception(texts.stepMessage, 'at step')],
    },
    {
      ...timed,
      traceId,
      spanId: '0000000000000002',
      parentSpanId: '0000000000000001',
      name: SPAN_NAMES.case,
      attributes: attributesOf({
        [SPAN_ATTR.fingerprint]: 'fp-1',
        [SPAN_ATTR.suite]: 'header',
        [SPAN_ATTR.title]: texts.title,
        [SPAN_ATTR.filePath]: 'src/header.test.ts',
        [SPAN_ATTR.params]: JSON.stringify(texts.params),
        [SPAN_ATTR.status]: 'fail',
      }),
      events: [exception(texts.message, texts.stack)],
    },
    {
      ...timed,
      traceId,
      spanId: '0000000000000001',
      name: SPAN_NAMES.run,
      attributes: [],
      events: [],
    },
  ]
}

const requestOf = (texts: Texts, spans: Span[], idempotencyKey: string) => ({
  resourceSpans: [
    {
      resource: {
        attributes: attributesOf({
          [RESOURCE_ATTR.project]: 'acme/binary',
          [RESOURCE_ATTR.commitSha]: 'd00dfee',
          [RESOURCE_ATTR.branch]: texts.branch,
          [RESOURCE_ATTR.ciProvider]: 'github_actions',
          [RESOURCE_ATTR.trigger]: 'push',
          [RESOURCE_ATTR.idempotencyKey]: idempotencyKey,
        }),
      },
      scopeSpans: [{ spans }],
    },
  ],
})

const declaring = (spans: Span[]) =>
  spans.map((span) =>
    span.name === SPAN_NAMES.run
      ? { ...span, attributes: attributesOf({ [SPAN_ATTR.traceSpanCount]: String(spans.length) }) }
      : span,
  )

const varint = (value: number): Buffer => {
  const bytes: number[] = []
  let rest = value
  while (rest > 127) {
    bytes.push((rest % 128) | 128)
    rest = Math.floor(rest / 128)
  }
  return Buffer.from([...bytes, rest])
}

const bytesField = (field: number, content: Buffer): Buffer =>
  Buffer.concat([varint(field * 8 + 2), varint(content.length), content])
const textField = (field: number, text: string): Buffer => bytesField(field, Buffer.from(text))
const fixedField = (field: number, value: string): Buffer => {
  const content = Buffer.alloc(8)
  content.writeBigUInt64LE(BigInt(value))
  return Buffer.concat([varint(field * 8 + 1), content])
}

const attributeFields = (field: number, attributes: Attribute[]): Buffer[] =>
  attributes.map(({ key, value }) =>
    bytesField(
      field,
      Buffer.concat([textField(1, key), bytesField(2, textField(1, value.stringValue))]),
    ),
  )

const protobufOf = ({ resourceSpans }: ReturnType<typeof requestOf>): Buffer => {
  const [{ resource, scopeSpans }] = resourceSpans as [(typeof resourceSpans)[number]]
  const spans = scopeSpans[0]!.spans.map((span) =>
    bytesField(
      2,
      Buffer.concat([
        bytesField(1, Buffer.from(span.traceId, 'hex')),
        bytesField(2, Buffer.from(span.spanId, 'hex')),
        ...(span.parentSpanId ? [bytesField(4, Buffer.from(span.parentSpanId, 'hex'))] : []),
        textField(5, span.name),
        fixedField(7, span.startTimeUnixNano),
        fixedField(8, span.endTimeUnixNano),
        ...attributeFields(9, span.attributes),
        ...span.events.map((event) =>
          bytesField(
            11,
            Buffer.concat([
              fixedField(1, event.timeUnixNano),
              textField(2, event.name),
              ...attributeFields(3, event.attributes),
            ]),
          ),
        ),
        bytesField(15, Buffer.concat([varint(3 * 8), varint(span.status.code)])),
      ]),
    ),
  )
  return bytesField(
    1,
    Buffer.concat([
      bytesField(1, Buffer.concat(attributeFields(1, resource.attributes))),
      bytesField(2, Buffer.concat(spans)),
    ]),
  )
}

describe.skipIf(!hasDb)('a run with characters Postgres cannot store', { timeout: 60_000 }, () => {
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

  const seedProject = async () => {
    const slug = `unstorable-${randomUUID().slice(0, 8)}`
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    const token = generateToken()
    await prisma.ingestToken.create({
      data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(token) },
    })
    return { token, projectId: project.id }
  }

  const post = async (token: string, url: string, payload: string | Buffer, type: string) => {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}`, 'content-type': type },
      payload,
    })
    return response.statusCode
  }

  const expectStored = async (projectId: string) => {
    for (let tick = 0; tick < 20; tick += 1) {
      await worker.tick()
      if ((await prisma.testExecution.count({ where: { projectId } })) > 0) break
    }
    const texts = textsWith(REPLACED)
    const stored = await prisma.testExecution.findFirstOrThrow({
      where: { projectId },
      include: { identity: true, run: true },
    })
    expect(stored.run.branch).toBe(texts.branch)
    expect(stored.identity.title).toBe(texts.title)
    expect(stored.identity.params).toEqual(texts.params)
    expect(stored.errorMessage).toBe(texts.message)
    expect(stored.errorSignatureId).not.toBeNull()
    expect(stored.spans).toMatchObject([
      { name: texts.step, attributes: texts.attributes, error: { message: texts.stepMessage } },
    ])
  }

  describe.each(CHARACTERS)('with %s', (_kind, character) => {
    const texts = textsWith(character)

    it('is stored from /v1/ingest, and a retry of it is the same run', async () => {
      const { token, projectId } = await seedProject()
      const body = JSON.stringify(batchOf(texts, `unstorable-${character}-run`))

      expect(await post(token, '/v1/ingest', body, 'application/json')).toBe(202)
      expect(await post(token, '/v1/ingest', body, 'application/json')).toBe(202)

      await expectStored(projectId)
      expect(await prisma.ingestionJob.count({ where: { projectId } })).toBe(1)
    })

    it.each([
      ['JSON', OTLP_CONTENT_TYPES.json, JSON.stringify],
      ['protobuf', OTLP_CONTENT_TYPES.protobuf, protobufOf],
    ])('is stored from /v1/traces as %s, whole and in parts', async (_encoding, type, encode) => {
      const key = `unstorable-${character}-trace`
      const whole = await seedProject()
      const inParts = await seedProject()
      const traceId = randomUUID().replaceAll('-', '')
      const spans = declaring(spansOf(texts, traceId))

      expect(
        await post(whole.token, '/v1/traces', encode(requestOf(texts, spans, key)), type),
      ).toBe(200)
      for (const span of spans) {
        const part = encode(requestOf(texts, [span], key))
        expect(await post(inParts.token, '/v1/traces', part, type)).toBe(200)
      }

      await expectStored(whole.projectId)
      await expectStored(inParts.projectId)
    })
  })
})
