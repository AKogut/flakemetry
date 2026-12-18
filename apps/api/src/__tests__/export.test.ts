import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { get, type IncomingMessage } from 'node:http'
import { constants, gunzipSync } from 'node:zlib'

import { createPrismaClient, generateToken, hashToken, type PrismaClient } from '@flakemetry/db'
import { EXPORT_DATASETS } from '@flakemetry/queries'
import {
  createMemoryObjectStore,
  type ObjectStore,
  projectArtifactPrefix,
} from '@flakemetry/storage'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp } from '../app'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const WEBHOOK_SECRET = 'whsec_do_not_export_me'
const WEBHOOK_PATH = 'services/T000/B000/do-not-export-me'

const seed = async (scopes: string[]) => {
  const slug = `export-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug } })
  const raw = generateToken()
  const tokenHash = hashToken(raw)

  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'api', tokenHash, scopes },
  })
  await prisma.notificationChannel.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      kind: 'webhook',
      target: `https://hooks.test/${WEBHOOK_PATH}`,
      secret: WEBHOOK_SECRET,
    },
  })
  await prisma.run.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      idempotencyKey: randomUUID(),
      commitSha: 'abc1234',
      branch: 'main',
      ciProvider: 'local',
      trigger: 'manual',
      status: 'passed',
      startedAt: new Date(),
    },
  })

  return { raw, tokenHash, orgId: org.id, projectId: project.id, slug }
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

interface Line {
  type: string
  dataset?: string
  data?: Record<string, unknown>
  rows?: number
  artifacts?: number
  counts?: Record<string, number>
}

const archive = (body: Buffer): Line[] =>
  gunzipSync(body)
    .toString('utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Line)

const ROWS = 3_000

const seedLarge = async () => {
  const seeded = await seed(['read'])
  const { orgId, projectId } = seeded
  await prisma.testIdentity.createMany({
    data: Array.from({ length: ROWS }, (_, index) => ({
      orgId,
      projectId,
      fingerprint: randomUUID(),
      filePath: 'e2e/large.spec.ts',
      suite: randomUUID().repeat(20),
      title: `test ${index}`,
    })),
  })
  return seeded
}

const withoutListing = (): ObjectStore => ({
  ...createMemoryObjectStore(),
  list: async () => {
    throw new Error('connect ECONNREFUSED the-bucket:9000')
  },
})

const withoutQueriesAfter = (allowed: number): PrismaClient => {
  let seen = 0
  return new Proxy(prisma, {
    get: (target, property) => {
      if (property !== '$queryRawUnsafe') return Reflect.get(target, property) as unknown
      return async (sql: string, ...values: unknown[]) => {
        seen += 1
        if (seen > allowed) throw new Error('terminating connection of the-database:5432')
        return target.$queryRawUnsafe(sql, ...values)
      }
    },
  })
}

const waitFor = async <Value>(read: () => Promise<Value | null | undefined>): Promise<Value> =>
  vi.waitFor(
    async () => {
      const value = await read()
      if (value === null || value === undefined) throw new Error('still waiting')
      return value
    },
    { timeout: 15_000, interval: 50 },
  )

const endedExport = async (projectId: string) =>
  waitFor(async () =>
    prisma.dataRequest.findFirst({
      where: { projectId, kind: 'export', status: { not: 'running' } },
    }),
  )

const receive = async (response: Response): Promise<{ bytes: Buffer; complete: boolean }> => {
  const chunks: Uint8Array[] = []
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(chunk)
    }
    return { bytes: Buffer.concat(chunks), complete: true }
  } catch {
    return { bytes: Buffer.concat(chunks), complete: false }
  }
}

const readable = (bytes: Buffer): string =>
  bytes.length === 0
    ? ''
    : gunzipSync(bytes, { finishFlush: constants.Z_SYNC_FLUSH }).toString('utf8')

describe.skipIf(!hasDb)('project export', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    app = buildApp({ prisma })
    await app.ready()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('streams a manifest, the rows and a closing summary', async () => {
    const { raw } = await seed(['read'])

    const response = await app.inject({ method: 'GET', url: '/v1/export', headers: bearer(raw) })
    const lines = archive(response.rawPayload)

    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toBe('application/gzip')
    expect(lines[0]).toMatchObject({ type: 'manifest', version: 1 })
    expect(lines.at(-1)?.type).toBe('summary')
    expect(lines.at(-1)?.counts).toMatchObject({ run: 1, project: 1 })
  })

  it('offers the archive as a named download', async () => {
    const { raw, slug } = await seed(['read'])

    const response = await app.inject({ method: 'GET', url: '/v1/export', headers: bearer(raw) })

    expect(response.headers['content-disposition']).toContain(`flakemetry-${slug}-`)
    expect(response.headers['content-disposition']).toContain('.ndjson.gz')
  })

  it('carries no credential into the archive', async () => {
    const { raw, tokenHash } = await seed(['read'])

    const response = await app.inject({ method: 'GET', url: '/v1/export', headers: bearer(raw) })
    const body = gunzipSync(response.rawPayload).toString('utf8')

    // The export is served on a read credential. Shipping the token hash or a webhook
    // signing secret would turn "download my data" into "take the project's keys".
    expect(body).not.toContain(tokenHash)
    expect(body).not.toContain(WEBHOOK_SECRET)
    expect(body).not.toContain(WEBHOOK_PATH)
    // The rows themselves are still there — the omission is a column, not a table.
    expect(body).toContain('"dataset":"notification_channel"')
    expect(body).toContain('"kind":"webhook"')
  })

  it('leaves the audit log out, because a token has no role', async () => {
    const { raw, orgId, projectId } = await seed(['read'])
    await prisma.auditEvent.create({
      data: { orgId, projectId, action: 'policy.updated', target: 'only-for-managers' },
    })

    const response = await app.inject({ method: 'GET', url: '/v1/export', headers: bearer(raw) })
    const lines = archive(response.rawPayload)

    expect(lines.at(-1)?.counts).not.toHaveProperty('audit_event')
    expect(gunzipSync(response.rawPayload).toString('utf8')).not.toContain('only-for-managers')
  })

  it('refuses an ingest token', async () => {
    const { raw } = await seed(['ingest'])

    const response = await app.inject({ method: 'GET', url: '/v1/export', headers: bearer(raw) })

    expect(response.statusCode).toBe(403)
  })

  it('refuses a request with no token at all', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/export' })

    expect(response.statusCode).toBe(401)
  })

  it('exports one project only', async () => {
    const mine = await seed(['read'])
    const theirs = await seed(['read'])

    const response = await app.inject({
      method: 'GET',
      url: '/v1/export',
      headers: bearer(mine.raw),
    })
    const body = gunzipSync(response.rawPayload).toString('utf8')

    expect(body).toContain(mine.projectId)
    expect(body).not.toContain(theirs.projectId)
  })

  it('inventories the artifacts when object storage is configured', async () => {
    const { raw, orgId, projectId } = await seed(['read'])
    const store = createMemoryObjectStore()
    await store.put(
      `${projectArtifactPrefix(orgId, projectId)}run/r/0/shot.png`,
      new Uint8Array([1]),
      'image/png',
    )

    const withStore = buildApp({ prisma, store })
    await withStore.ready()
    const response = await withStore.inject({
      method: 'GET',
      url: '/v1/export',
      headers: bearer(raw),
    })
    await withStore.close()

    const lines = archive(response.rawPayload)
    expect(lines.filter((line) => line.type === 'artifact')).toHaveLength(1)
    expect(lines.at(-1)?.artifacts).toBe(1)
  })

  it('records the export in the audit log', async () => {
    const { raw, projectId } = await seed(['read'])

    await app.inject({ method: 'GET', url: '/v1/export', headers: bearer(raw) })

    const records = await prisma.dataRequest.findMany({ where: { projectId, kind: 'export' } })
    expect(records).toHaveLength(1)
    expect(records[0]?.status).toBe('completed')
    expect(records[0]?.rowCount).toBeGreaterThan(0)
  })

  it.each([
    ['the bucket', () => buildApp({ prisma, store: withoutListing() })],
    ['the database', () => buildApp({ prisma: withoutQueriesAfter(9) })],
  ])('ends the response and keeps answering when %s fails halfway', async (_what, build) => {
    const { raw, projectId } = await seedLarge()
    const failing = build()
    const address = await failing.listen({ port: 0, host: '127.0.0.1' })

    const response = await fetch(`${address}/v1/export`, { headers: bearer(raw) })
    const archived = await receive(response)
    const health = await fetch(`${address}/health`)
    const runs = await fetch(`${address}/v1/runs`, { headers: bearer(raw) })
    const record = await endedExport(projectId)
    await failing.close()

    expect(response.status).toBe(200)
    expect(archived.complete).toBe(false)
    expect(archived.bytes.length).toBeGreaterThan(0)
    expect(readable(archived.bytes)).toContain('"type":"manifest"')
    expect(readable(archived.bytes)).not.toContain('"type":"summary"')
    expect([health.status, runs.status]).toEqual([200, 200])
    expect(record.status).toBe('failed')
    expect(record.error).toBe(
      'the database or the artifact store failed before the archive was complete',
    )
    expect(record.completedAt).not.toBeNull()
  })

  it('stops reading the project when the client goes away, and records it', async () => {
    const { raw, projectId } = await seedLarge()
    let pages = 0
    const counting = new Proxy(prisma, {
      get: (target, property) => {
        if (property !== '$queryRawUnsafe') return Reflect.get(target, property) as unknown
        return async (sql: string, ...values: unknown[]) => {
          pages += 1
          return target.$queryRawUnsafe(sql, ...values)
        }
      },
    })
    const listening = buildApp({ prisma: counting })
    const address = await listening.listen({ port: 0, host: '127.0.0.1' })

    const download = get(`${address}/v1/export`, { headers: bearer(raw) })
    const [response] = (await once(download, 'response')) as [IncomingMessage]
    await once(response, 'readable')
    response.destroy()
    const record = await endedExport(projectId)
    await listening.close()

    expect(pages).toBeLessThan(EXPORT_DATASETS.length)
    expect(record.status).toBe('failed')
    expect(record.error).toBe('the download was closed before the archive was complete')
  })
})
