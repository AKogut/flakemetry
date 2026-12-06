import { randomUUID } from 'node:crypto'

import { createPrismaClient, generateToken, hashToken } from '@flakemetry/db'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { buildApp } from '../app'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const EVERY_SCOPE = ['ingest', 'read', 'quarantine']

const seed = async (scopes: string[], revokedAt: Date | null = null) => {
  const slug = `tok-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      name: 'api',
      tokenHash: hashToken(raw),
      scopes,
      revokedAt,
    },
  })
  return raw
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

describe.skipIf(!hasDb)('token endpoint', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    app = buildApp({ prisma })
    await app.ready()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('tells a token exactly the scopes it carries', async () => {
    for (const scopes of [['ingest'], ['read'], ['quarantine'], EVERY_SCOPE]) {
      const raw = await seed(scopes)

      const response = await app.inject({ method: 'GET', url: '/v1/token', headers: bearer(raw) })

      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual({ scopes })
    }
  })

  it('treats a token with no stored scopes as ingest-only', async () => {
    const raw = await seed([])

    const response = await app.inject({ method: 'GET', url: '/v1/token', headers: bearer(raw) })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ scopes: ['ingest'] })
  })

  it('refuses a request with no token', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/token' })

    expect(response.statusCode).toBe(401)
    expect(response.json().error).toBe('unauthorized')
  })

  it('refuses a revoked token', async () => {
    const raw = await seed(EVERY_SCOPE, new Date())

    const response = await app.inject({ method: 'GET', url: '/v1/token', headers: bearer(raw) })

    expect(response.statusCode).toBe(401)
  })

  it('answers with the scopes and nothing else', async () => {
    const raw = await seed(['read'])

    const response = await app.inject({ method: 'GET', url: '/v1/token', headers: bearer(raw) })

    expect(Object.keys(response.json())).toEqual(['scopes'])
  })
})
