import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type IngestRunBatch, MAX_EXECUTIONS_PER_BATCH } from '@flakemetry/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TestRunRecorder } from '../recorder'
import { buildIdempotencyKey, deliverRun, resolveRunContext } from '../runtime'

const NOW = new Date('2026-12-17T10:00:00.000Z')

const ENV = {
  GITHUB_ACTIONS: 'true',
  GITHUB_RUN_ID: '9000001',
  GITHUB_SHA: 'abc1234',
  GITHUB_REF_NAME: 'main',
}

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'flakemetry-shards-'))
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ receiptId: 'r-1', acceptedExecutions: 1 }))),
  )
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

interface Job {
  durationMs: number
  tests?: number
  env?: Record<string, string>
}

const deliver = async ({ durationMs, tests = 1, env = {} }: Job): Promise<IngestRunBatch[]> => {
  const jobEnv = { ...ENV, ...env }
  const recorder = new TestRunRecorder(resolveRunContext(jobEnv, { current: 1, total: 2 }))
  recorder.startRun(NOW)
  for (let index = 0; index < tests; index += 1) {
    recorder.record({
      filePath: 'login.spec.ts',
      suite: 'auth',
      title: `test ${index}`,
      status: 'pass',
      startedAt: NOW,
      durationMs,
    })
  }
  recorder.finishRun('passed', NOW)
  vi.mocked(fetch).mockClear()
  await deliverRun(
    recorder,
    buildIdempotencyKey(recorder.context, jobEnv),
    {
      endpoint: 'http://api.local',
      token: 'fmk_x',
      transport: 'json',
      outputFile: join(directory, 'results.json'),
    },
    jobEnv,
    directory,
  )
  return vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith('/v1/ingest'))
    .map(([, init]) => JSON.parse(String(init?.body)) as IngestRunBatch)
}

const written = (): IngestRunBatch =>
  JSON.parse(readFileSync(join(directory, 'results.json'), 'utf8')) as IngestRunBatch

describe('jobs of one CI run with the same shard number', () => {
  it('send two runs that say they belong together', async () => {
    const [chromium] = await deliver({ durationMs: 100 })
    const [webkit] = await deliver({ durationMs: 200 })

    expect(chromium?.idempotencyKey).toMatch(/^github_actions-9000001-1-shard1-[0-9a-f]{12}$/)
    expect(webkit?.idempotencyKey).not.toBe(chromium?.idempotencyKey)
    expect([chromium, webkit].map((run) => run?.resource)).toEqual([
      expect.objectContaining({ ciRunId: '9000001', shardIndex: 1, shardTotal: 2 }),
      expect.objectContaining({ ciRunId: '9000001', shardIndex: 1, shardTotal: 2 }),
    ])
  })

  it('send one run when the same results go twice, also from the results file', async () => {
    const [first] = await deliver({ durationMs: 100 })
    const [second] = await deliver({ durationMs: 100 })

    expect(second?.idempotencyKey).toBe(first?.idempotencyKey)
    expect(written().idempotencyKey).toBe(first?.idempotencyKey)
  })

  it('send the key they were given, when they were given one', async () => {
    const env = { FLAKEMETRY_IDEMPOTENCY_KEY: 'nightly-chromium-1' }
    const [run] = await deliver({ durationMs: 100, env })

    expect(run?.idempotencyKey).toBe('nightly-chromium-1')
  })

  it('name the part of a large run after everything else', async () => {
    const parts = await deliver({ durationMs: 100, tests: MAX_EXECUTIONS_PER_BATCH + 1 })

    const { idempotencyKey } = written()
    expect(idempotencyKey).toMatch(/-shard1-[0-9a-f]{12}$/)
    expect(parts.map((part) => part.idempotencyKey)).toEqual([
      `${idempotencyKey}-part1`,
      `${idempotencyKey}-part2`,
    ])
  })
})
