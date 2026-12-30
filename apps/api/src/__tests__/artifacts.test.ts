import { artifactPresignResponseSchema, MAX_ARTIFACT_NAME_LENGTH } from '@flakemetry/contracts'
import { createPrismaClient, generateToken, hashToken } from '@flakemetry/db'
import { signArtifacts } from '@flakemetry/queries'
import { createMemoryObjectStore } from '@flakemetry/storage'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { buildApp } from '../app'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const seedToken = async () => {
  const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug: 'web' } })
  const raw = generateToken()
  await prisma.ingestToken.create({
    data: { orgId: org.id, projectId: project.id, name: 'ci', tokenHash: hashToken(raw) },
  })
  return { raw, projectId: project.id }
}

const presignBody = {
  idempotencyKey: 'gh-990001-1',
  artifacts: [
    { executionIndex: 0, name: 'shot.png', contentType: 'image/png', sizeBytes: 2048 },
    { executionIndex: 0, name: 'trace.zip', contentType: 'application/zip', sizeBytes: 4096 },
  ],
}

describe.skipIf(!hasDb)('POST /v1/artifacts/presign', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    await prisma.ingestToken.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('presigns upload URLs namespaced to the token project', async () => {
    const { raw, projectId } = await seedToken()
    app = buildApp({ prisma, store: createMemoryObjectStore() })

    const res = await app.inject({
      method: 'POST',
      url: '/v1/artifacts/presign',
      headers: { authorization: `Bearer ${raw}` },
      payload: presignBody,
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { items: { name: string; key: string; uploadUrl: string }[] }
    expect(body.items).toHaveLength(2)
    expect(body.items[0]?.key).toContain(`proj/${projectId}/run/gh-990001-1/0/shot.png`)
    expect(body.items[0]?.uploadUrl).toContain('upload=1')
    expect(body.items[0]?.uploadUrl).toContain('len=2048')
  })

  it('gives each attachment its own object, also to a client that asks for one name twice', async () => {
    const { raw } = await seedToken()
    app = buildApp({ prisma, store: createMemoryObjectStore() })
    const names = ['shot.png', 'shot.png', 'log file', 'log-file']

    const res = await app.inject({
      method: 'POST',
      url: '/v1/artifacts/presign',
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        idempotencyKey: 'gh-990001-1',
        artifacts: [
          ...names.map((name) => ({ executionIndex: 0, name })),
          { executionIndex: 1, name: 'shot.png' },
        ].map((item) => ({ ...item, contentType: 'image/png', sizeBytes: 1 })),
      },
    })

    expect(res.statusCode).toBe(200)
    const { items } = artifactPresignResponseSchema.parse(res.json())
    expect(items.map((item) => item.name)).toEqual([...names, 'shot.png'])
    expect(items.map((item) => item.key.split('/run/gh-990001-1/')[1])).toEqual([
      '0/shot.png',
      '0/shot-2.png',
      '0/log-file',
      '0/log-file-2',
      '1/shot.png',
    ])
    for (const item of items) expect(item.uploadUrl).toContain(`/${item.key}?`)
  })

  it('names an object without the credential in the name of an attachment', async () => {
    const { raw } = await seedToken()
    app = buildApp({ prisma, store: createMemoryObjectStore() })
    const names = ['answer token=hunter2.txt', 'answer token=letmein.txt']

    const res = await app.inject({
      method: 'POST',
      url: '/v1/artifacts/presign',
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        idempotencyKey: 'gh-990001-1',
        artifacts: names.map((name) => ({
          executionIndex: 0,
          name,
          contentType: 'text/plain',
          sizeBytes: 1,
        })),
      },
    })

    const { items } = artifactPresignResponseSchema.parse(res.json())
    expect(items.map((item) => item.name)).toEqual(names)
    expect(new Set(items.map((item) => item.key)).size).toBe(2)
    for (const item of items) {
      expect(`${item.key} ${item.uploadUrl}`).toContain('REDACTED')
      expect(`${item.key} ${item.uploadUrl}`).not.toMatch(/hunter2|letmein/)
    }
  })

  it('rate-limits presign requests per project', async () => {
    const { raw } = await seedToken()
    app = buildApp({
      prisma,
      store: createMemoryObjectStore(),
      rateLimit: { max: 1, windowMs: 60_000 },
    })

    const first = await app.inject({
      method: 'POST',
      url: '/v1/artifacts/presign',
      headers: { authorization: `Bearer ${raw}` },
      payload: presignBody,
    })
    const second = await app.inject({
      method: 'POST',
      url: '/v1/artifacts/presign',
      headers: { authorization: `Bearer ${raw}` },
      payload: presignBody,
    })

    expect(first.statusCode).toBe(200)
    expect(second.statusCode).toBe(429)
  })

  it('rejects an unsupported content type with 415', async () => {
    const { raw } = await seedToken()
    app = buildApp({ prisma, store: createMemoryObjectStore() })

    const res = await app.inject({
      method: 'POST',
      url: '/v1/artifacts/presign',
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        idempotencyKey: 'gh-990001-1',
        artifacts: [
          {
            executionIndex: 0,
            name: 'evil.exe',
            contentType: 'application/x-msdownload',
            sizeBytes: 10,
          },
        ],
      },
    })

    expect(res.statusCode).toBe(415)
  })

  it('answers 400 with the reason to a name over the limit, and takes one at the limit', async () => {
    const { raw } = await seedToken()
    app = buildApp({ prisma, store: createMemoryObjectStore() })
    const ask = (name: string) =>
      app.inject({
        method: 'POST',
        url: '/v1/artifacts/presign',
        headers: { authorization: `Bearer ${raw}` },
        payload: {
          ...presignBody,
          artifacts: [presignBody.artifacts[1], { ...presignBody.artifacts[0], name }],
        },
      })

    const refused = await ask('a'.repeat(MAX_ARTIFACT_NAME_LENGTH + 1))
    expect(refused.statusCode).toBe(400)
    expect(refused.json()).toEqual({
      error: 'invalid_payload',
      issues: [{ path: 'artifacts.1.name', message: expect.stringContaining('1024') }],
    })

    const accepted = await ask('a'.repeat(MAX_ARTIFACT_NAME_LENGTH))
    expect(accepted.statusCode).toBe(200)
  })

  it('returns 501 when no object store is configured', async () => {
    const { raw } = await seedToken()
    app = buildApp({ prisma, store: null })

    const res = await app.inject({
      method: 'POST',
      url: '/v1/artifacts/presign',
      headers: { authorization: `Bearer ${raw}` },
      payload: presignBody,
    })

    expect(res.statusCode).toBe(501)
  })

  it('rejects requests without a token', async () => {
    app = buildApp({ prisma, store: createMemoryObjectStore() })
    const res = await app.inject({
      method: 'POST',
      url: '/v1/artifacts/presign',
      payload: presignBody,
    })
    expect(res.statusCode).toBe(401)
  })
})

describe('signArtifacts', () => {
  it('signs refs that carry a key and leaves keyless refs unsigned', async () => {
    const store = createMemoryObjectStore()
    const signed = await signArtifacts(store, [
      {
        name: 'shot.png',
        contentType: 'image/png',
        path: 'a/shot.png',
        key: 'org/o/proj/p/0/shot.png',
        sizeBytes: 12,
      },
      { name: 'local.png', contentType: 'image/png', path: 'a/local.png' },
    ])

    expect(signed[0]?.url).toContain('org/o/proj/p/0/shot.png')
    expect(signed[0]?.sizeBytes).toBe(12)
    expect(signed[1]?.url).toBeNull()
  })

  it('refuses to sign a key outside the tenant prefix (cross-tenant BOLA guard)', async () => {
    const store = createMemoryObjectStore()
    const signed = await signArtifacts(
      store,
      [
        { name: 'mine.png', contentType: 'image/png', path: 'a', key: 'org/me/proj/p/0/mine.png' },
        {
          name: 'victim.png',
          contentType: 'image/png',
          path: 'a',
          key: 'org/victim/proj/q/0/victim.png',
        },
      ],
      { keyPrefix: 'org/me/proj/p/' },
    )

    expect(signed[0]?.url).toContain('org/me/proj/p/0/mine.png')
    expect(signed[1]?.url).toBeNull()
  })
})
