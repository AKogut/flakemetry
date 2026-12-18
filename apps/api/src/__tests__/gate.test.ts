import { createPrismaClient, generateToken, hashToken, IngestionQueue } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { buildApp } from '../app'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const at = (iso: string) => new Date(iso)
const PR_COMMIT = 'abc1234'

const seedRun = async () => {
  const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug: 'web' } })
  const tenant = { orgId: org.id, projectId: project.id }
  const raw = generateToken()
  await prisma.ingestToken.create({ data: { ...tenant, name: 'ci', tokenHash: hashToken(raw) } })

  const broken = await prisma.testIdentity.create({
    data: {
      ...tenant,
      fingerprint: 'fp-new',
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'logs in',
    },
  })
  const run = await prisma.run.create({
    data: {
      ...tenant,
      idempotencyKey: 'pr-1',
      commitSha: PR_COMMIT,
      branch: 'feature/x',
      prNumber: 7,
      ciProvider: 'github_actions',
      trigger: 'pull_request',
      status: 'failed',
      startedAt: at('2026-07-16T10:00:00Z'),
    },
  })
  await prisma.testExecution.create({
    data: {
      ...tenant,
      runId: run.id,
      testIdentityId: broken.id,
      attempt: 1,
      status: 'fail',
      durationMs: 1800,
      errorMessage: 'Timeout',
      startedAt: at('2026-07-16T10:00:01Z'),
    },
  })

  return { raw, tenant }
}

const queueBatch = (
  tenant: { orgId: string; projectId: string },
  commitSha: string,
  shard: { shardIndex?: number; shardTotal?: number } = {},
) =>
  new IngestionQueue(prisma).enqueue({
    ...tenant,
    idempotencyKey: `queued-${commitSha}`,
    payload: {
      resource: { commitSha, branch: 'feature/x', ...shard },
      executions: [],
    },
  })

describe.skipIf(!hasDb)('GET /v1/runs/gate', () => {
  beforeEach(async () => {
    await prisma.ingestionJob.deleteMany()
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.ingestToken.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('rejects an unauthenticated request', async () => {
    const app = buildApp({ prisma })
    const res = await app.inject({
      method: 'GET',
      url: `/v1/runs/gate?commitSha=${PR_COMMIT}&baseBranch=main`,
    })
    expect(res.statusCode).toBe(401)
    await app.close()
  })

  it('requires a base branch', async () => {
    const { raw } = await seedRun()
    const app = buildApp({ prisma })
    const res = await app.inject({
      method: 'GET',
      url: `/v1/runs/gate?commitSha=${PR_COMMIT}`,
      headers: { authorization: `Bearer ${raw}` },
    })
    expect(res.statusCode).toBe(400)
    await app.close()
  })

  it('blocks an unseen new failure and renders a gate comment', async () => {
    const { raw } = await seedRun()
    const app = buildApp({ prisma })
    const res = await app.inject({
      method: 'GET',
      url: `/v1/runs/gate?commitSha=${PR_COMMIT}&baseBranch=main`,
      headers: { authorization: `Bearer ${raw}` },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      found: boolean
      gate: { verdict: string; newFailures: number }
      markdown: string
    }
    expect(body.found).toBe(true)
    expect(body.gate.verdict).toBe('block')
    expect(body.gate.newFailures).toBe(1)
    expect(body.markdown).toContain('flakemetry:pr-gate')
    await app.close()
  })

  it('tells what of the commit is still to come, beside the verdict so far', async () => {
    const { raw, tenant } = await seedRun()
    await queueBatch(tenant, PR_COMMIT)
    const app = buildApp({ prisma })
    const ask = async (path: string) =>
      (
        await app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${raw}` } })
      ).json() as {
        gate?: { verdict: string; progress: Record<string, unknown> }
        summary?: { progress: Record<string, unknown> }
        markdown: string
      }

    const gate = await ask(`/v1/runs/gate?commitSha=${PR_COMMIT}&baseBranch=main`)
    const summary = await ask(`/v1/runs/summary?commitSha=${PR_COMMIT}`)

    expect(gate.gate?.verdict).toBe('block')
    for (const answer of [gate.gate, summary.summary]) {
      expect(answer?.progress).toMatchObject({
        complete: false,
        waiting: true,
        queuedBatches: 1,
        reason: '1 batch is still in the queue',
      })
    }
    expect(gate.markdown).toContain('**Incomplete:** 1 batch is still in the queue.')
    expect(summary.markdown).toContain('**Incomplete:** 1 batch is still in the queue.')
    await app.close()
  })

  it('tells what is in the queue when no run of the commit is processed yet', async () => {
    const { raw, tenant } = await seedRun()
    await queueBatch(tenant, 'fee1dead', { shardIndex: 2, shardTotal: 3 })
    const app = buildApp({ prisma })

    for (const path of ['gate?baseBranch=main&', 'summary?']) {
      const response = await app.inject({
        method: 'GET',
        url: `/v1/runs/${path}commitSha=fee1dead`,
        headers: { authorization: `Bearer ${raw}` },
      })

      expect(response.statusCode).toBe(200)
      expect(response.json()).toMatchObject({
        found: false,
        progress: {
          waiting: true,
          queuedBatches: 1,
          reason: '1 batch is still in the queue, shards 1, 3 of 3 have not arrived',
        },
      })
    }
    await app.close()
  })
})
