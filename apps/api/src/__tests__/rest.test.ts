import { randomUUID } from 'node:crypto'

import { REST_ENDPOINTS } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken, type Prisma } from '@flakemetry/db'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { buildApp } from '../app'
import { openApiDocument, READ_ROUTES } from '../rest'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const seed = async (scopes: string[]) => {
  const slug = `rest-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'api', tokenHash: hashToken(raw), scopes },
  })
  return { raw, orgId: org.id, projectId: project.id }
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

describe('openapi document', () => {
  it('describes every route that is registered', () => {
    const document = openApiDocument('0.1.0') as { paths: Record<string, unknown> }

    // Generated from REST_ENDPOINTS — the same table the human reference is built from —
    // so a spec that disagrees with the implementation is not expressible. It covers the
    // whole surface, not only the read routes, which is why the count is checked against
    // the documented endpoints rather than against READ_ROUTES.
    const documented = new Set(
      REST_ENDPOINTS.map((endpoint) => endpoint.path.replace(/:(\w+)/g, '{$1}')),
    )
    expect(Object.keys(document.paths).sort()).toEqual([...documented].sort())
    expect(document.paths['/v1/runs/{runId}']).toBeDefined()
    expect(document.paths['/v1/ingest']).toBeDefined()
  })

  it('still registers every read route it describes', () => {
    expect(READ_ROUTES.length).toBeGreaterThan(0)
    for (const route of READ_ROUTES) {
      expect(REST_ENDPOINTS.some((endpoint) => endpoint.path === route.path)).toBe(true)
    }
  })
})

describe.skipIf(!hasDb)('read API', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    app = buildApp({ prisma })
    await app.ready()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('serves the openapi document without a token', async () => {
    const response = await app.inject({ method: 'GET', url: '/openapi.json' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ openapi: '3.1.0' })
  })

  it('lists runs for a token carrying the read scope', async () => {
    const { raw } = await seed(['read'])

    const response = await app.inject({ method: 'GET', url: '/v1/runs', headers: bearer(raw) })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ items: [] })
  })

  it('refuses an ingest token on the read API', async () => {
    const { raw } = await seed(['ingest'])

    const response = await app.inject({ method: 'GET', url: '/v1/runs', headers: bearer(raw) })

    // The whole point of scopes: a credential handed to a script or a dashboard must not
    // also be able to forge test data, and the converse must hold too.
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toBe('insufficient_scope')
  })

  it('refuses a read token on the ingest path', async () => {
    const { raw } = await seed(['read'])

    const response = await app.inject({
      method: 'POST',
      url: '/v1/ingest',
      headers: bearer(raw),
      payload: {},
    })

    expect(response.statusCode).toBe(403)
  })

  it('treats a token with no scopes as ingest-only', async () => {
    const { raw } = await seed([])

    const read = await app.inject({ method: 'GET', url: '/v1/runs', headers: bearer(raw) })

    // Tokens predating scopes must not silently gain read.
    expect(read.statusCode).toBe(403)
  })

  it('rejects an absent token before it looks at scopes', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/runs' })

    expect(response.statusCode).toBe(401)
  })

  it('does not serve another project runs', async () => {
    const mine = await seed(['read'])
    const theirs = await seed(['read'])
    const run = await prisma.run.create({
      data: {
        orgId: theirs.orgId,
        projectId: theirs.projectId,
        idempotencyKey: randomUUID(),
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'local',
        trigger: 'manual',
        status: 'passed',
        startedAt: new Date(),
      },
    })

    const list = await app.inject({ method: 'GET', url: '/v1/runs', headers: bearer(mine.raw) })
    const direct = await app.inject({
      method: 'GET',
      url: `/v1/runs/${run.id}`,
      headers: bearer(mine.raw),
    })

    expect(list.json().items).toEqual([])
    expect(direct.statusCode).toBe(404)
  })

  it('validates query parameters instead of trusting them', async () => {
    const { raw } = await seed(['read'])

    const response = await app.inject({
      method: 'GET',
      url: '/v1/runs?limit=99999',
      headers: bearer(raw),
    })

    expect(response.statusCode).toBe(400)
  })

  it('coerces numeric and boolean query parameters', async () => {
    const { raw } = await seed(['read'])

    const response = await app.inject({
      method: 'GET',
      url: '/v1/flaky?limit=5&minScore=0.5&includeQuarantined=false',
      headers: bearer(raw),
    })

    // They arrive as strings; the shared contract expects a number and a boolean.
    expect(response.statusCode).toBe(200)
  })

  it('filters the flaky board before the limit', async () => {
    const { raw, orgId, projectId } = await seed(['read'])
    const add = async (
      fingerprint: string,
      score: number,
      quarantined: boolean,
      lastFlakedAt: Date | null = null,
    ) => {
      const identity = await prisma.testIdentity.create({
        data: {
          orgId,
          projectId,
          fingerprint,
          filePath: 'e2e/x.spec.ts',
          suite: 'x',
          title: fingerprint,
          quarantined,
        },
      })
      await prisma.flakyScore.create({
        data: {
          testIdentityId: identity.id,
          orgId,
          projectId,
          score,
          flipRate: 0,
          passOnRerunRate: 0,
          sameShaVariance: 0,
          entropy: 0,
          failIsolation: 0,
          modelVersion: 'test',
          reasonCodes: [] as Prisma.InputJsonValue,
          lastFlakedAt,
        },
      })
      return identity.id
    }
    await add('fp-loud', 0.9, false)
    const flaked = await add('fp-flaked', 0.2, false, new Date())
    const held = await add('fp-held', 0.4, true)

    const response = await app.inject({
      method: 'GET',
      url: '/v1/flaky?quarantinedOnly=true&limit=1',
      headers: bearer(raw),
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().items).toHaveLength(1)
    expect(response.json().items[0].testIdentityId).toBe(held)

    const withSignal = await app.inject({
      method: 'GET',
      url: '/v1/flaky?withSignalOnly=true&limit=1',
      headers: bearer(raw),
    })

    expect(
      withSignal.json().items.map((item: { testIdentityId: string }) => item.testIdentityId),
    ).toEqual([flaked])
  })

  it('rejects a quarantinedOnly that is not true or false', async () => {
    const { raw } = await seed(['read'])

    const response = await app.inject({
      method: 'GET',
      url: '/v1/flaky?quarantinedOnly=maybe',
      headers: bearer(raw),
    })

    expect(response.statusCode).toBe(400)
  })

  it('404s a run that does not exist rather than 500', async () => {
    const { raw } = await seed(['read'])

    const response = await app.inject({
      method: 'GET',
      url: `/v1/runs/${randomUUID()}`,
      headers: bearer(raw),
    })

    expect(response.statusCode).toBe(404)
  })

  it('still lets an ingest token fetch a run summary', async () => {
    const { raw } = await seed(['ingest'])

    const response = await app.inject({
      method: 'GET',
      url: '/v1/runs/summary?commitSha=abc1234',
      headers: bearer(raw),
    })

    // The PR-comment action holds an ingest token and reads this. Scoping must not break it.
    expect(response.statusCode).toBe(200)
  })

  const addRun = async (
    { orgId, projectId }: { orgId: string; projectId: string },
    branch: string,
    startedAt = new Date(),
  ) =>
    prisma.run.create({
      data: {
        orgId,
        projectId,
        idempotencyKey: randomUUID(),
        commitSha: 'abc1234',
        branch,
        ciProvider: 'local',
        trigger: 'manual',
        status: 'passed',
        startedAt,
      },
    })

  it.each(['2024', 'true', '1e3', '0x10', ' 7'])('filters by a branch named "%s"', async (name) => {
    const project = await seed(['read'])
    const run = await addRun(project, name)
    await addRun(project, 'main')

    const response = await app.inject({
      method: 'GET',
      url: '/v1/runs',
      query: { branch: name },
      headers: bearer(project.raw),
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().items.map((item: { id: string }) => item.id)).toEqual([run.id])
  })

  it.each(['/v1/flaky', '/v1/health'])('takes a number as an owner on %s', async (url) => {
    const { raw } = await seed(['read'])

    const response = await app.inject({
      method: 'GET',
      url,
      query: { owner: '2024' },
      headers: bearer(raw),
    })

    expect(response.statusCode).toBe(200)
  })

  it('reads a year as a date, not as milliseconds since 1970', async () => {
    const project = await seed(['read'])
    await addRun(project, 'old', new Date('2023-12-31T23:00:00Z'))
    const recent = await addRun(project, 'new', new Date('2024-01-01T01:00:00Z'))

    const response = await app.inject({
      method: 'GET',
      url: '/v1/runs?since=2024',
      headers: bearer(project.raw),
    })

    expect(response.json().items.map((item: { id: string }) => item.id)).toEqual([recent.id])
  })

  it.each([
    '/v1/runs?limit=true',
    '/v1/runs?limit=2&limit=3',
    '/v1/runs?branch=a&branch=b',
    '/v1/runs?branch=%00',
    '/v1/runs?cursor=nope',
    '/v1/runs?since=yesterday',
    '/v1/runs?since=-000001-01-01T00:00:00Z',
    '/v1/runs?until=%2B010000-01-01T00:00:00Z',
    '/v1/flaky?includeQuarantined=1',
    '/v1/health?days=1.5',
  ])('answers 400 to %s', async (url) => {
    const { raw } = await seed(['read'])

    const response = await app.inject({ method: 'GET', url, headers: bearer(raw) })

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toBe('invalid_query')
  })

  it('says in words which parameter is wrong', async () => {
    const { raw } = await seed(['read'])

    const response = await app.inject({
      method: 'GET',
      url: '/v1/runs?branch=%00&cursor=nope',
      headers: bearer(raw),
    })

    expect(response.json().message).toBe(
      'branch: cannot hold a NUL character; cursor: Invalid UUID',
    )
  })

  const ID_ENDPOINTS = REST_ENDPOINTS.filter((endpoint) => /:\w+Id\b/.test(endpoint.path))

  it('knows the endpoints that take an id', () => {
    expect(ID_ENDPOINTS.map((endpoint) => endpoint.path).sort()).toEqual([
      '/v1/executions/:executionId/rca',
      '/v1/runs/:runId',
      '/v1/tests/:testIdentityId',
      '/v1/tests/:testIdentityId/quarantine',
    ])
  })

  it.each(
    ID_ENDPOINTS.flatMap((endpoint) =>
      ['nope', '42', '%00', `${randomUUID()}x`].map((id) => ({ ...endpoint, id })),
    ),
  )('answers 404 to $method $path with the id $id', async ({ method, path, id }) => {
    const { raw } = await seed(['read', 'quarantine'])

    const response = await app.inject({
      method,
      url: path.replace(/:\w+Id\b/, id),
      headers: bearer(raw),
      ...(method === 'POST' ? { payload: { decision: 'quarantined' } } : {}),
    })

    expect(response.statusCode).toBe(404)
    expect(response.json().error).toBe('not_found')
  })
})
