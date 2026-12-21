import { randomUUID } from 'node:crypto'

import { type FlakemetryPlugin, REST_ENDPOINTS, TOKEN_SCOPES } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken } from '@flakemetry/db'
import { createMemoryObjectStore } from '@flakemetry/storage'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildApp } from '../app'
import { openApiDocument } from '../rest'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const COMMIT = 'abc1234'
const ENOUGH_FOR_A_MASS_FAILURE = 5
const DAY_MS = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS)
const today = new Date(new Date().toISOString().slice(0, 10))

const plugin: FlakemetryPlugin = {
  name: 'one-test',
  apiVersion: 1,
  parse: async () => ({
    startedAt: null,
    executions: [
      {
        filePath: 'cart.test.ts',
        suite: 'cart',
        title: 'adds an item',
        status: 'pass',
        attempt: 1,
        durationMs: 5,
        error: null,
      },
    ],
  }),
}

const seedProject = async () => {
  const slug = `answers-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: slug, slug, repository: 'acme/shop', codeowners: '* @acme/web' },
  })
  const token = generateToken()
  await prisma.ingestToken.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      name: 'all',
      tokenHash: hashToken(token),
      scopes: [...TOKEN_SCOPES],
    },
  })
  return { token, tenant: { orgId: org.id, projectId: project.id } }
}

const seedRun = (tenant: { orgId: string; projectId: string }, name: string, startedAt: Date) =>
  prisma.run.create({
    data: {
      ...tenant,
      idempotencyKey: `${name}-1`,
      commitSha: COMMIT,
      branch: name,
      prNumber: 7,
      ciProvider: 'github_actions',
      ciRunId: '4711',
      shardIndex: 1,
      shardTotal: 2,
      variant: 'chromium',
      trigger: 'pull_request',
      status: 'failed',
      startedAt,
      finishedAt: new Date(startedAt.getTime() + 60_000),
      durationMs: 60_000,
      failedCount: ENOUGH_FOR_A_MASS_FAILURE,
    },
  })

const seedResults = async (tenant: { orgId: string; projectId: string }) => {
  await seedRun(tenant, 'main', daysAgo(2))
  const run = await seedRun(tenant, 'feature', daysAgo(1))
  const cluster = await prisma.errorCluster.create({
    data: { ...tenant, label: 'timeouts', knownIssueRef: 'acme/shop#1' },
  })
  const signature = await prisma.errorSignature.create({
    data: {
      ...tenant,
      normalizedHash: 'timeout',
      sampleMessage: 'Timeout',
      stackTemplate: '',
      clusterId: cluster.id,
    },
  })

  const failed = await Promise.all(
    Array.from({ length: ENOUGH_FOR_A_MASS_FAILURE }, async (_, index) => {
      const test = await prisma.testIdentity.create({
        data: {
          ...tenant,
          fingerprint: `fp-${index}`,
          filePath: 'cart.test.ts',
          suite: 'cart',
          title: `pays ${index}`,
          params: { variant: 'chromium' },
          aliases: ['fp-old'],
          quarantined: true,
          quarantineReason: 'fails on Mondays',
          quarantineOverride: 'quarantined',
          quarantineOverrideAt: daysAgo(1),
        },
      })
      const execution = await prisma.testExecution.create({
        data: {
          ...tenant,
          runId: run.id,
          testIdentityId: test.id,
          status: 'fail',
          durationMs: 1800,
          errorMessage: 'Timeout',
          errorSignatureId: signature.id,
          artifactsRef: [
            {
              name: 'shot.png',
              contentType: 'image/png',
              path: 'shot.png',
              key: 'a',
              sizeBytes: 1,
            },
          ],
          startedAt: daysAgo(1),
        },
      })
      return { test, execution }
    }),
  )
  const { test, execution } = failed[0]!
  const ofTest = { ...tenant, testIdentityId: test.id }

  await prisma.rcaReport.create({
    data: {
      ...tenant,
      executionId: execution.id,
      signatureId: signature.id,
      summary: 'The payment page is slow',
      likelyCause: 'A cold cache',
      suggestedAction: 'Warm it up',
      confidence: 0.8,
      similarPast: [{ signatureId: signature.id, summary: 'Slow', resolution: 'Warmed up' }],
      llmModel: 'a-model',
      tokenCost: 10,
    },
  })
  await prisma.flakyScore.create({
    data: {
      ...ofTest,
      score: 0.7,
      flipRate: 0.5,
      passOnRerunRate: 0.4,
      sameShaVariance: 0.3,
      entropy: 0.9,
      failIsolation: 0.2,
      reasonCodes: [{ code: 'FLIPS', message: 'flipped pass/fail' }],
      lastFlakedAt: daysAgo(1),
      modelVersion: '1.0.0',
    },
  })
  await prisma.identityStitch.create({
    data: {
      ...ofTest,
      level: 'L3',
      fromFingerprint: 'fp-old',
      fromFilePath: 'basket.test.ts',
      fromTitle: 'pays',
      toFilePath: 'cart.test.ts',
      toTitle: 'pays 0',
      confidence: 0.9,
      runStartedAt: daysAgo(1),
    },
  })
  await prisma.testHealthEvent.createMany({
    data: [
      { ...ofTest, kind: 'flaked', createdAt: daysAgo(3) },
      { ...ofTest, kind: 'stabilized', createdAt: daysAgo(1) },
    ],
  })
  await prisma.flakyTrends.create({ data: { ...tenant, day: today, quarantinedCount: 1 } })
  await prisma.suiteDaily.create({
    data: { ...tenant, suite: 'cart', day: today, total: 2, passed: 1, failed: 1 },
  })
  return { runId: run.id, testIdentityId: test.id, executionId: execution.id }
}

const resource = { ciProvider: 'local', commitSha: COMMIT, branch: 'main', trigger: 'manual' }
const startedAt = daysAgo(1).toISOString()

const bodies: Record<string, unknown> = {
  '/v1/ingest': {
    contractVersion: '0.1.0',
    idempotencyKey: 'answers-batch',
    resource,
    run: { status: 'passed', startedAt },
    executions: [],
  },
  '/v1/ingest/junit': {
    idempotencyKey: 'answers-junit',
    resource,
    xml: '<testsuite name="cart"><testcase name="pays" time="0.1"/></testsuite>',
  },
  '/v1/ingest/plugin/:name': { idempotencyKey: 'answers-plugin', resource, content: 'pays: ok' },
  '/v1/traces': {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                name: 'has no trace id',
                spanId: '00000000000000aa',
                startTimeUnixNano: '1',
                endTimeUnixNano: '2',
              },
            ],
          },
        ],
      },
    ],
  },
  '/v1/artifacts/presign': {
    idempotencyKey: 'answers-files',
    artifacts: [{ executionIndex: 0, name: 'a.png', contentType: 'image/png', sizeBytes: 1 }],
  },
  '/v1/codeowners': { content: '* @acme/web' },
  '/v1/notifications/routing': { channels: [] },
  '/v1/tests/:testIdentityId/quarantine': { decision: 'quarantined' },
}

const queries: Record<string, string[]> = {
  '/v1/runs': ['?limit=1'],
  '/v1/runs/summary': [`?commitSha=${COMMIT}`, '?commitSha=fffffff'],
  '/v1/runs/gate': [`?commitSha=${COMMIT}&baseBranch=main`, '?commitSha=fffffff&baseBranch=main'],
}

interface Schema {
  $ref?: string
  anyOf?: Schema[]
  oneOf?: Schema[]
  items?: Schema
  properties?: Record<string, Schema>
}

const { components, paths } = openApiDocument('0.0.0') as {
  components: { schemas: Record<string, Schema> }
  paths: Record<
    string,
    Record<string, { responses: Record<string, { content?: Record<string, { schema?: Schema }> }> }>
  >
}

const describedFields = (schema: Schema | undefined, seen = new Set<string>()): string[] => {
  if (!schema) return []
  if (schema.$ref) {
    if (seen.has(schema.$ref)) return []
    seen.add(schema.$ref)
    return describedFields(components.schemas[schema.$ref.split('/').at(-1)!], seen)
  }
  const nested = [
    schema.items,
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
    ...Object.values(schema.properties ?? {}),
  ]
  return [
    ...Object.keys(schema.properties ?? {}),
    ...nested.flatMap((part) => describedFields(part, seen)),
  ]
}

const isEmpty = (value: unknown): boolean =>
  value === null || (Array.isArray(value) && value.length === 0)

const filledFields = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(filledFields)
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value)
    .filter(([, inner]) => !isEmpty(inner))
    .flatMap(([field, inner]) => [field, ...filledFields(inner)])
}

describe.skipIf(!hasDb)('the answers /openapi.json describes', () => {
  let app: FastifyInstance
  let token: string
  let ids: Record<string, string>

  beforeAll(async () => {
    const { token: raw, tenant } = await seedProject()
    token = raw
    ids = { ...(await seedResults(tenant)), name: plugin.name }
    app = buildApp({
      prisma,
      store: createMemoryObjectStore(),
      plugins: [plugin],
    })
    await app.ready()
  })

  afterAll(async () => {
    await app?.close()
    await prisma.$disconnect()
  })

  it.each(REST_ENDPOINTS)('fills every field of $method $path', async ({ method, path }) => {
    const answers = []
    for (const query of queries[path] ?? ['']) {
      const answer = await app.inject({
        method,
        url: path.replace(/:(\w+)/g, (_, name: string) => ids[name]!) + query,
        headers: { authorization: `Bearer ${token}` },
        ...(bodies[path] ? { payload: bodies[path] } : {}),
      })
      expect(answer.statusCode).toBeLessThan(300)
      answers.push(answer)
    }

    const { responses } = paths[path.replace(/:(\w+)/g, '{$1}')]![method.toLowerCase()]!
    const { content } = responses[answers[0]!.statusCode]!
    const schema = content?.['application/json']?.schema
    if (!schema) return
    const filled = new Set(answers.flatMap((answer) => filledFields(answer.json())))
    expect(describedFields(schema).filter((field) => !filled.has(field))).toEqual([])
  })
})
