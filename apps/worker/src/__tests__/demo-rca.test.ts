import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import type { LlmProvider, LlmRequest } from '@flakemetry/ai'
import { CONTRACT_VERSION, type IngestRunBatch, ingestRunBatchSchema } from '@flakemetry/contracts'
import { createPrismaClient } from '@flakemetry/db'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  analyseDemo,
  DEFAULT_NIGHTLY_ANALYSES,
  MAX_NIGHTLY_ANALYSES,
  parseDemoRcaArgs,
  readAnalyses,
  renderNight,
  writeAnalyses,
} from '../demo-rca'
import { processJob } from '../processor'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()
const NOW = new Date('2026-12-16T12:00:00Z')

describe('parseDemoRcaArgs', () => {
  it('needs the history and caps what one night may ask for', () => {
    expect(parseDemoRcaArgs([])).toMatchObject({ ok: false })
    expect(parseDemoRcaArgs(['--history', 'h'])).toEqual({
      ok: true,
      args: { history: 'h', limit: DEFAULT_NIGHTLY_ANALYSES, summary: undefined },
    })
    expect(parseDemoRcaArgs(['--history', 'h', '--limit', '0'])).toMatchObject({
      ok: true,
      args: { limit: 0 },
    })
    for (const limit of ['-1', '1.5', 'many', String(MAX_NIGHTLY_ANALYSES + 1)]) {
      expect(parseDemoRcaArgs(['--history', 'h', '--limit', limit])).toMatchObject({ ok: false })
    }
  })
})

interface Failure {
  title: string
  message?: string
  stack?: string
}

const batchOf = (day: number, failures: Failure[]): IngestRunBatch =>
  ingestRunBatchSchema.parse({
    contractVersion: CONTRACT_VERSION,
    idempotencyKey: `demo-run-${day}`,
    resource: {
      ciProvider: 'github_actions',
      commitSha: 'abc1234',
      branch: 'main',
      trigger: 'push',
    },
    run: {
      status: 'failed',
      startedAt: `2026-12-${String(day).padStart(2, '0')}T05:00:00.000Z`,
      finishedAt: `2026-12-${String(day).padStart(2, '0')}T05:10:00.000Z`,
    },
    executions: failures.map(({ title, message, stack }) => ({
      filePath: 'tests/rooms.test.ts',
      suite: 'rooms',
      title,
      status: message ? 'fail' : 'pass',
      attempt: 1,
      durationMs: 10,
      startedAt: `2026-12-${String(day).padStart(2, '0')}T05:01:00.000Z`,
      ...(message ? { error: { type: 'AssertionError', message, stack } } : {}),
    })),
  })

const answering = (): LlmProvider & { asked: LlmRequest[] } => {
  const asked: LlmRequest[] = []
  return {
    name: 'stand-in',
    model: 'stand-in-1',
    asked,
    complete: async (request) => {
      asked.push(request)
      return {
        text: JSON.stringify({
          summary: `summary ${asked.length}`,
          likelyCause: `cause ${asked.length}`,
          suggestedAction: `action ${asked.length}`,
          confidence: 0.6,
        }),
        inputTokens: 900,
        outputTokens: 100,
      }
    },
  }
}

describe.skipIf(!hasDb)('analyseDemo', () => {
  let history: string
  let slug: string

  beforeEach(() => {
    slug = `rooms-${randomUUID().slice(0, 8)}`
    history = mkdtempSync(join(tmpdir(), 'demo-rca-'))
  })
  afterEach(async () => {
    rmSync(history, { recursive: true, force: true })
    await prisma.org.deleteMany({ where: { slug: { startsWith: 'demo-rca-' } } })
  })
  afterAll(async () => {
    await prisma.$disconnect()
  })

  const replay = async (batches: IngestRunBatch[]): Promise<string> => {
    const orgSlug = `demo-rca-${randomUUID().slice(0, 8)}`
    const org = await prisma.org.create({ data: { name: orgSlug, slug: orgSlug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: slug, slug } })
    mkdirSync(join(history, slug), { recursive: true })
    for (const [index, batch] of batches.entries()) {
      writeFileSync(join(history, slug, `${index}__run.json.gz`), gzipSync(JSON.stringify(batch)))
      await processJob(prisma, batch, {
        orgId: org.id,
        projectId: project.id,
        now: batch.run.startedAt,
      })
    }
    return project.id
  }

  const nextNight = async (batches: IngestRunBatch[]): Promise<string> => {
    await prisma.org.deleteMany({ where: { slug: { startsWith: 'demo-rca-' } } })
    return replay(batches)
  }

  const TIMEOUT = { title: 'books a room', message: 'Timeout 45000ms exceeded', stack: 'at a.ts' }
  const CREATED = { title: 'creates a room', message: 'expected 201 to be 200' }

  it('pays for a failure once and puts the analysis back on a new database', async () => {
    const batches = [batchOf(1, [TIMEOUT, CREATED])]
    await replay(batches)
    const provider = answering()

    const first = await analyseDemo(prisma, provider, history, 10, () => NOW)
    expect(first.written).toHaveLength(2)
    expect(provider.asked).toHaveLength(2)

    const projectId = await nextNight(batches)
    const second = await analyseDemo(prisma, provider, history, 10, () => NOW)

    expect(second).toMatchObject({ restored: 2, unmatched: 0, pending: 0, written: [] })
    expect(provider.asked).toHaveLength(2)
    const reports = await prisma.rcaReport.findMany({
      where: { projectId },
      include: { execution: { include: { identity: true } } },
    })
    expect(reports.map((report) => report.execution?.identity.title).sort()).toEqual([
      'books a room',
      'creates a room',
    ])
    expect(reports.every((report) => report.llmModel === 'stand-in-1')).toBe(true)
    expect(reports.every((report) => report.createdAt.getTime() === NOW.getTime())).toBe(true)
  })

  it('keeps the link between an analysis and the earlier ones the model saw', async () => {
    const batches = [batchOf(1, [TIMEOUT]), batchOf(2, [{ ...TIMEOUT, message: 'expected a bed' }])]
    await replay([batches[0]!])
    await analyseDemo(prisma, answering(), history, 10, () => NOW)
    await nextNight(batches)

    const provider = answering()
    const night = await analyseDemo(prisma, provider, history, 10, () => NOW)
    expect(night).toMatchObject({ restored: 1, written: [{ project: slug }] })
    expect(provider.asked[0]!.prompt).toContain('Failures in other runs of this project (1)')

    const projectId = await nextNight(batches)
    await analyseDemo(prisma, null, history, 10, () => NOW)
    const signatures = await prisma.errorSignature.findMany({ where: { projectId } })
    const grounded = await prisma.rcaReport.findMany({
      where: { projectId, NOT: { similarPast: { equals: [] } } },
    })
    expect(grounded).toHaveLength(1)
    const [prior] = grounded[0]!.similarPast as { signatureId: string }[]
    expect(signatures.map((signature) => signature.id)).toContain(prior!.signatureId)
    expect(prior!.signatureId).not.toBe(grounded[0]!.signatureId)
  })

  it('analyses only the failure a test page opens on, most shared first, up to the limit', async () => {
    await replay([
      batchOf(1, [{ title: 'books a room', message: 'an old failure nobody sees' }]),
      batchOf(2, [
        TIMEOUT,
        CREATED,
        { title: 'deletes a room', message: 'expected 201 to be 200' },
        { title: 'lists rooms', message: 'test failed' },
      ]),
    ])
    const provider = answering()

    const night = await analyseDemo(prisma, provider, history, 1, () => NOW)

    expect(night.pending).toBe(2)
    expect(night.written).toMatchObject([{ tests: 2 }])
    expect(provider.asked).toHaveLength(1)
    expect(provider.asked[0]!.prompt).toContain('expected 201 to be 200')
    expect(renderNight(night, provider.model)).toContain('1 new, 0 saved earlier, 1 waiting')
  })

  it('sends the failure as it was recorded, without its secrets', async () => {
    await replay([
      batchOf(1, [
        {
          title: 'signs in',
          message: 'login failed for owner@example.com',
          stack: 'Error: login failed\n    at signIn (tests/auth.ts:12:3)',
        },
      ]),
    ])
    const provider = answering()
    await analyseDemo(prisma, provider, history, 10, () => NOW)

    expect(provider.asked[0]!.prompt).toContain('at signIn')
    expect(provider.asked[0]!.prompt).not.toContain('owner@example.com')
  })

  it('writes nothing without a model and leaves the failures waiting', async () => {
    await replay([batchOf(1, [TIMEOUT])])
    const night = await analyseDemo(prisma, null, history, 10, () => NOW)
    expect(night).toMatchObject({ restored: 0, pending: 1, written: [] })
    expect(readAnalyses(history)).toEqual({})
    expect(renderNight(night, null)).toContain('No model key')
  })

  it('gives up after two failed requests in a row and keeps what it has', async () => {
    await replay([
      batchOf(1, [
        TIMEOUT,
        CREATED,
        { title: 'deletes a room', message: 'expected a bed' },
        { title: 'lists rooms', message: 'expected ten rooms' },
      ]),
    ])
    const good = answering()
    const complete = vi
      .fn<LlmProvider['complete']>()
      .mockImplementationOnce(good.complete)
      .mockRejectedValue(new Error('the credit is spent'))

    const night = await analyseDemo(prisma, { ...good, complete }, history, 10, () => NOW)

    expect(complete).toHaveBeenCalledTimes(3)
    expect(night.written).toHaveLength(1)
    expect(night.problems).toEqual(['the credit is spent', 'the credit is spent'])
    expect(Object.keys(readAnalyses(history)[slug] ?? {})).toHaveLength(1)
  })

  it('counts an answer that is not an analysis and saves nothing for it', async () => {
    await replay([batchOf(1, [TIMEOUT])])
    const provider: LlmProvider = {
      ...answering(),
      complete: async () => ({ text: '{"summary":"cut o', inputTokens: 900, outputTokens: 1024 }),
    }
    const night = await analyseDemo(prisma, provider, history, 10, () => NOW)
    expect(night).toMatchObject({ unreadable: 1, written: [] })
    expect(readAnalyses(history)).toEqual({})
  })

  it('finds the failure of an analysis again when signatures are computed differently', async () => {
    const batches = [batchOf(1, [TIMEOUT]), batchOf(2, [{ ...TIMEOUT, message: 'expected a bed' }])]
    await replay([batches[0]!])
    await analyseDemo(prisma, answering(), history, 10, () => NOW)
    await nextNight(batches)
    await analyseDemo(prisma, answering(), history, 10, () => NOW)
    const before = readAnalyses(history)

    const older = JSON.parse(
      Object.keys(before[slug]!).reduce(
        (text, hash, index) => text.replaceAll(hash, `older-${index}`),
        JSON.stringify(before),
      ),
    ) as typeof before
    writeAnalyses(history, older)
    expect(readAnalyses(history)).not.toEqual(before)
    await nextNight(batches)

    const night = await analyseDemo(prisma, null, history, 10, () => NOW)
    expect(night).toMatchObject({ restored: 2, unmatched: 0, pending: 0 })
    expect(readAnalyses(history)).toEqual(before)
  })

  it('says when a saved analysis matches no failure any more', async () => {
    const batches = [batchOf(1, [TIMEOUT])]
    await replay(batches)
    await analyseDemo(prisma, answering(), history, 10, () => NOW)
    await nextNight([batchOf(1, [CREATED])])

    const night = await analyseDemo(prisma, null, history, 10, () => NOW)
    expect(night).toMatchObject({ restored: 0, unmatched: 1, pending: 1 })
    expect(renderNight(night, null)).toContain('1 saved analyses match no failure')
  })
})
