import { randomUUID } from 'node:crypto'

import { REST_ENDPOINTS, TOKEN_SCOPES } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken } from '@flakemetry/db'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp } from '../app'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const WINDOW_MS = 60_000
const ELAPSED_MS = 18_500
const SECONDS_LEFT = '42'

const LIMITED = REST_ENDPOINTS.filter((endpoint) => endpoint.auth !== 'none')

describe.skipIf(!hasDb)('a rate limited request', () => {
  let app: FastifyInstance
  let token: string
  let badge: string
  let clock: number

  beforeEach(async () => {
    const slug = `retry-${randomUUID().slice(0, 8)}`
    badge = `bdg_${randomUUID()}`
    token = generateToken()
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: slug, slug, badgeToken: badge },
    })
    await prisma.ingestToken.create({
      data: {
        orgId: org.id,
        projectId: project.id,
        name: 'all',
        tokenHash: hashToken(token),
        scopes: [...TOKEN_SCOPES],
      },
    })
    clock = 1_000_000
    app = buildApp({
      prisma,
      rateLimit: { max: 1, windowMs: WINDOW_MS },
      rateLimitNow: () => clock,
      plugins: [{ name: 'tap', apiVersion: 1, parse: () => ({ startedAt: null, executions: [] }) }],
    })
    await app.ready()
  })

  afterEach(async () => {
    await app.close()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const headers = () => ({ authorization: `Bearer ${token}` })

  const spendTheOnlyRequest = async () => {
    const first = await app.inject({ method: 'GET', url: '/v1/token', headers: headers() })
    expect(first.statusCode).toBe(200)
    clock += ELAPSED_MS
  }

  it.each(LIMITED)('says when to try $method $path again', async ({ method, path }) => {
    await spendTheOnlyRequest()

    const response = await app.inject({
      method,
      url: path.replace(/:\w+Id\b/, randomUUID()).replace(':name', 'tap'),
      headers: headers(),
      ...(method === 'GET' ? {} : { payload: {} }),
    })

    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe(SECONDS_LEFT)
  })

  it('says when to try a tRPC procedure again', async () => {
    await spendTheOnlyRequest()

    const response = await app.inject({ method: 'GET', url: '/trpc/runs.list', headers: headers() })

    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe(SECONDS_LEFT)
  })

  it('says when to try a badge again', async () => {
    const url = `/badge/${badge}/health.svg`
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200)
    clock += ELAPSED_MS

    const response = await app.inject({ method: 'GET', url })

    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe(SECONDS_LEFT)
  })
})
