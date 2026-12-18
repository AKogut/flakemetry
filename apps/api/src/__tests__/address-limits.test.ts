import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

import { createPrismaClient, generateToken, hashToken, type PrismaClient } from '@flakemetry/db'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import { type AppOptions, buildApp, FAILED_AUTH_LIMIT } from '../app'
import { apiMetrics } from '../telemetry'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const ATTACKER = '203.0.113.7'
const NEIGHBOUR = '198.51.100.2'

const seedToken = async (): Promise<string> => {
  const slug = `limits-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(raw) },
  })
  return raw
}

const countingLookups = () => {
  const counter = { lookups: 0 }
  const client = new Proxy(prisma, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown
      if (property !== 'ingestToken') {
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value
      }
      const delegate = value as PrismaClient['ingestToken']
      return {
        update: delegate.update.bind(delegate),
        findFirst: (...args: Parameters<PrismaClient['ingestToken']['findFirst']>) => {
          counter.lookups += 1
          return delegate.findFirst(...args)
        },
      }
    },
  }) as PrismaClient
  return { client, counter }
}

const serve = async (options: Partial<AppOptions> & { prisma: PrismaClient }) => {
  const app = buildApp(options)
  await app.listen({ host: '127.0.0.1', port: 0 })
  const { port } = app.server.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`
  const headers = (token: string | null, from?: string): Record<string, string> => ({
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(from ? { 'x-forwarded-for': from } : {}),
  })
  const summary = (token: string | null, from?: string) =>
    fetch(`${base}/v1/runs/summary?commitSha=abc1234`, { headers: headers(token, from) })
  const get = (path: string, token: string | null, from?: string) =>
    fetch(`${base}${path}`, { headers: headers(token, from) })
  const post = (path: string, token: string | null, from?: string) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { ...headers(token, from), 'content-type': 'application/json' },
      body: '{}',
    })
  return { app, summary, get, post }
}

const wrong = (n: number) => `fm_${'0'.repeat(40)}${String(n).padStart(8, '0')}`

const statuses = async (count: number, send: (n: number) => Promise<Response>) => {
  const seen: number[] = []
  for (let n = 0; n < count; n += 1) seen.push((await send(n)).status)
  return seen
}

describe.skipIf(!hasDb)('limits keyed by the client address', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('refuses a burst of bad tokens from one address without a lookup and still serves another address', async () => {
    const raw = await seedToken()
    const { client, counter } = countingLookups()
    const rateLimited = vi.spyOn(apiMetrics.rateLimited, 'add')
    const api = await serve({ prisma: client, trustProxy: ['127.0.0.1'] })

    try {
      const burst = await statuses(FAILED_AUTH_LIMIT.max, (n) => api.summary(wrong(n), ATTACKER))
      expect(burst).toEqual(Array.from({ length: FAILED_AUTH_LIMIT.max }, () => 401))
      expect(counter.lookups).toBe(FAILED_AUTH_LIMIT.max)

      const refused = await api.summary(wrong(0), ATTACKER)
      expect(refused.status).toBe(429)
      expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(await refused.json()).toMatchObject({ error: 'rate_limited' })
      expect((await api.summary(raw, ATTACKER)).status).toBe(429)
      expect((await api.summary(null, ATTACKER)).status).toBe(429)
      expect(counter.lookups).toBe(FAILED_AUTH_LIMIT.max)
      expect(rateLimited).toHaveBeenCalledWith(1, { limit: 'failed_auth' })

      const neighbour = await api.summary(raw, NEIGHBOUR)
      expect(neighbour.status).toBe(200)
      expect(await neighbour.json()).toMatchObject({ found: false })
      expect((await api.summary(wrong(1), NEIGHBOUR)).status).toBe(401)
    } finally {
      await api.app.close()
    }
  })

  it('never counts a request that authenticates', async () => {
    const raw = await seedToken()
    const max = 5
    const api = await serve({
      prisma,
      trustProxy: ['127.0.0.1'],
      failedAuthLimit: { max, windowMs: 60_000 },
    })

    try {
      expect(await statuses(max - 1, (n) => api.summary(wrong(n), ATTACKER))).toEqual(
        Array.from({ length: max - 1 }, () => 401),
      )

      const valid = await statuses(3 * max, () => api.summary(raw, ATTACKER))
      expect(valid).toEqual(Array.from({ length: 3 * max }, () => 200))

      expect((await api.summary(wrong(0), ATTACKER)).status).toBe(401)
      expect((await api.summary(raw, ATTACKER)).status).toBe(429)
    } finally {
      await api.app.close()
    }
  })

  it('counts failures on every authenticated route, tRPC included', async () => {
    const api = await serve({
      prisma,
      trustProxy: ['127.0.0.1'],
      failedAuthLimit: { max: 4, windowMs: 60_000 },
    })

    try {
      expect((await api.post('/v1/ingest', wrong(1), ATTACKER)).status).toBe(401)
      expect((await api.get('/v1/runs', wrong(2), ATTACKER)).status).toBe(401)
      expect((await api.get('/trpc/runs.list?input=%7B%7D', wrong(3), ATTACKER)).status).toBe(401)
      expect((await api.post('/v1/traces', null, ATTACKER)).status).toBe(401)

      expect((await api.post('/v1/artifacts/presign', wrong(5), ATTACKER)).status).toBe(429)
      expect((await api.get('/trpc/runs.list?input=%7B%7D', wrong(6), ATTACKER)).status).toBe(429)
    } finally {
      await api.app.close()
    }
  })

  it('lets the address try again once the window has passed', async () => {
    const { client, counter } = countingLookups()
    const api = await serve({
      prisma: client,
      trustProxy: ['127.0.0.1'],
      failedAuthLimit: { max: 3, windowMs: 500 },
    })

    try {
      expect(await statuses(3, (n) => api.summary(wrong(n), ATTACKER))).toEqual([401, 401, 401])
      const refused = await api.summary(wrong(3), ATTACKER)
      expect(refused.status).toBe(429)
      expect(refused.headers.get('retry-after')).toBe('1')
      expect(counter.lookups).toBe(3)

      await sleep(600)

      expect((await api.summary(wrong(4), ATTACKER)).status).toBe(401)
      expect(counter.lookups).toBe(4)
    } finally {
      await api.app.close()
    }
  })

  it('keys on the socket address when trustProxy is off', async () => {
    const raw = await seedToken()
    const api = await serve({ prisma, failedAuthLimit: { max: 3, windowMs: 60_000 } })

    try {
      expect(await statuses(3, (n) => api.summary(wrong(n), ATTACKER))).toEqual([401, 401, 401])
      expect((await api.summary(raw, NEIGHBOUR)).status).toBe(429)
    } finally {
      await api.app.close()
    }
  })

  it('ignores X-Forwarded-For from a peer it does not trust', async () => {
    const raw = await seedToken()
    const api = await serve({
      prisma,
      trustProxy: ['10.0.0.1'],
      failedAuthLimit: { max: 3, windowMs: 60_000 },
    })

    try {
      expect(await statuses(3, (n) => api.summary(wrong(n), ATTACKER))).toEqual([401, 401, 401])
      expect((await api.summary(raw, NEIGHBOUR)).status).toBe(429)
    } finally {
      await api.app.close()
    }
  })

  it('caps each address on the authenticated routes and leaves health, badges and the OpenAPI document alone', async () => {
    const raw = await seedToken()
    const rateLimited = vi.spyOn(apiMetrics.rateLimited, 'add')
    const api = await serve({
      prisma,
      trustProxy: ['127.0.0.1'],
      addressLimit: { max: 5, windowMs: 60_000 },
    })

    try {
      expect(await statuses(5, () => api.summary(raw, ATTACKER))).toEqual([200, 200, 200, 200, 200])
      const capped = await api.summary(raw, ATTACKER)
      expect(capped.status).toBe(429)
      expect(Number(capped.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(rateLimited).toHaveBeenCalledWith(1, { limit: 'address' })

      expect((await api.summary(raw, NEIGHBOUR)).status).toBe(200)

      for (const path of ['/health', '/openapi.json', '/badge/unknown/health.svg']) {
        expect(await statuses(10, () => api.get(path, null, ATTACKER))).toEqual(
          Array.from({ length: 10 }, () => 200),
        )
      }
    } finally {
      await api.app.close()
    }
  })
})
