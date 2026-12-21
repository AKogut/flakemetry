import { randomInt, randomUUID } from 'node:crypto'

import { buildApp } from '@flakemetry/api/app'
import type { IngestRunBatch } from '@flakemetry/contracts'
import { MAX_STORED_NAME_BYTES } from '@flakemetry/core'
import { createPrismaClient, generateToken, hashToken, IngestionQueue } from '@flakemetry/db'
import { getPrGate, type RunSummary } from '@flakemetry/queries'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createWorker, type Worker } from '../runner'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const noise = (): string =>
  Array.from({ length: 5000 }, () => String.fromCharCode(97 + randomInt(26))).join('')

const BRANCH = `feature/${noise()}`
const CI_RUN = noise()

const shardOf = (
  shardIndex: number,
  change: Partial<IngestRunBatch['resource']> = {},
): IngestRunBatch => {
  const startedAt = new Date(Date.now() - 60_000 + shardIndex)
  return {
    contractVersion: '0.1.0',
    idempotencyKey: randomUUID(),
    resource: {
      ciProvider: 'github_actions',
      ciRunId: CI_RUN,
      commitSha: 'abc1234',
      branch: BRANCH,
      trigger: 'push',
      shardIndex,
      shardTotal: 2,
      ...change,
    },
    run: { status: 'failed', startedAt },
    executions: [
      {
        filePath: `e2e/shard-${shardIndex}.spec.ts`,
        suite: 'cart',
        title: `adds item ${shardIndex}`,
        status: 'fail',
        attempt: 1,
        startedAt,
        durationMs: 5,
        error: { message: 'nothing was added' },
      },
    ],
  }
}

describe.skipIf(!hasDb)('a branch and a CI run id of several thousand characters', () => {
  const app = buildApp({ prisma })
  let worker: Worker
  let tenant: { orgId: string; projectId: string }
  let headers: { authorization: string }

  beforeAll(async () => {
    worker = createWorker(prisma, new IngestionQueue(prisma), { provider: null })
    const slug = `origin-${randomUUID()}`
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    tenant = { orgId: org.id, projectId: project.id }
    const token = generateToken()
    await prisma.ingestToken.create({
      data: { ...tenant, name: 'ci', tokenHash: hashToken(token), scopes: ['ingest', 'read'] },
    })
    headers = { authorization: `Bearer ${token}` }
  })

  afterAll(async () => {
    await app.close()
    await prisma.org.delete({ where: { id: tenant.orgId } })
    await prisma.$disconnect()
  })

  const send = async (payload: IngestRunBatch) => {
    const response = await app.inject({ method: 'POST', url: '/v1/ingest', headers, payload })
    expect(response.statusCode).toBe(202)
  }

  const work = async () => {
    for (let tick = 0; tick < 5; tick += 1) await worker.tick()
  }

  const read = async <Body>(url: string): Promise<Body> =>
    (await app.inject({ method: 'GET', url, headers })).json<Body>()

  const summary = async (): Promise<RunSummary> =>
    (await read<{ summary: RunSummary }>('/v1/runs/summary?commitSha=abc1234')).summary

  it('are stored cut, and everything that looks up by them finds the run', async () => {
    await send(shardOf(1))
    await work()
    await send(shardOf(2))

    expect((await summary()).progress).toMatchObject({
      complete: false,
      queuedBatches: 1,
      reason: expect.stringContaining('1 batch'),
    })

    await work()
    const whole = await summary()
    expect(whole.tests.map(({ title }) => title).sort()).toEqual(['adds item 1', 'adds item 2'])
    expect(whole.progress.complete).toBe(true)

    const runs = await prisma.run.findMany({ where: { projectId: tenant.projectId } })
    expect(runs).toHaveLength(2)
    for (const { branch, ciRunId } of runs) {
      expect(Buffer.byteLength(branch)).toBe(MAX_STORED_NAME_BYTES)
      expect(Buffer.byteLength(ciRunId!)).toBe(MAX_STORED_NAME_BYTES)
      expect(BRANCH.startsWith(branch.slice(0, branch.indexOf('…')))).toBe(true)
    }

    const listed = async (branch: string) =>
      (await read<{ items: object[] }>(`/v1/runs?branch=${encodeURIComponent(branch)}`)).items
    expect(await listed(BRANCH)).toHaveLength(2)
    expect(await listed(whole.branch)).toHaveLength(2)
    expect(await listed(`${BRANCH}2`)).toHaveLength(0)

    const failuresNewTo = async (baseBranch: string) =>
      (await getPrGate(prisma, tenant.projectId, 'abc1234', { baseBranch }))?.newFailures
    expect(await failuresNewTo('main')).toBe(2)
    expect(await failuresNewTo(BRANCH)).toBe(0)
  })
})
