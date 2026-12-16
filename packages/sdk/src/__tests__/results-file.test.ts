import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type IngestRunBatch, ingestRunBatchSchema } from '@flakemetry/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TestRunRecorder } from '../recorder'
import { resultsRootDir } from '../results-file'
import { deliverRun, resolveRunContext } from '../runtime'

const NOW = new Date('2026-12-16T10:00:00.000Z')
const ENDPOINT = 'http://api.local'

let project: string
let outputFile: string

const recorded = (): TestRunRecorder => {
  const recorder = new TestRunRecorder(resolveRunContext({}))
  recorder.startRun(NOW)
  recorder.record({
    filePath: 'login.spec.ts',
    suite: 'auth',
    title: 'logs in',
    status: 'fail',
    startedAt: NOW,
    durationMs: 10,
    error: { message: 'broken' },
    artifacts: [{ name: 'shot', contentType: 'image/png', path: '../test-results/shot.png' }],
  })
  recorder.finishRun('failed', NOW)
  return recorder
}

const written = (): IngestRunBatch & { rootDir: string } =>
  JSON.parse(readFileSync(outputFile, 'utf8')) as IngestRunBatch & { rootDir: string }

const answer = (url: string): unknown =>
  url.endsWith('/presign')
    ? {
        items: [{ executionIndex: 0, name: 'shot', key: 'k/shot', uploadUrl: 'http://s3.local/k' }],
      }
    : { receiptId: 'r-1', acceptedExecutions: 1 }

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'flakemetry-results-'))
  outputFile = join(project, 'out', 'results.json')
  mkdirSync(join(project, 'test-results'))
  writeFileSync(join(project, 'test-results', 'shot.png'), 'pixels')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => new Response(JSON.stringify(answer(url)), { status: 200 })),
  )
  vi.spyOn(process.stderr, 'write').mockReturnValue(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const sentBy = (name: string): IngestRunBatch[] =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith(name))
    .map(([, init]) => JSON.parse(String(init?.body)) as IngestRunBatch)

describe('a run sent as JSON', () => {
  it('points at the artifacts that were uploaded for it', async () => {
    const options = { endpoint: ENDPOINT, token: 'fmk_x', transport: 'json' as const }

    await deliverRun(recorded(), 'local-00000001', options, {}, join(project, 'e2e'))

    expect(sentBy('/v1/ingest')[0]?.executions[0]?.artifacts?.[0]?.key).toBe('k/shot')
  })
})

describe('the results file', () => {
  it('names the directory its artifact paths start from, relative to itself', async () => {
    await deliverRun(recorded(), 'local-00000001', { outputFile }, {}, join(project, 'e2e'))

    const contents = written()
    const artifact = contents.executions[0]?.artifacts?.[0]
    expect(contents.rootDir).toBe(join('..', 'e2e'))
    expect(artifact?.key).toBeUndefined()
    expect(join(resultsRootDir(outputFile, contents), artifact?.path ?? '')).toBe(
      join(project, 'test-results', 'shot.png'),
    )
  })

  it('is still a batch the API accepts', async () => {
    await deliverRun(recorded(), 'local-00000001', { outputFile }, {}, join(project, 'e2e'))

    expect(ingestRunBatchSchema.parse(written())).not.toHaveProperty('rootDir')
  })

  it('says which artifacts the reporter has sent', async () => {
    const options = { outputFile, endpoint: ENDPOINT, token: 'fmk_x', transport: 'json' as const }

    await deliverRun(recorded(), 'local-00000001', options, {}, join(project, 'e2e'))

    expect(written().executions[0]?.artifacts?.[0]?.key).toBe('k/shot')
  })

  it('counts from its own directory when it names none', () => {
    expect(resultsRootDir('/repo/out/results.json', { executions: [] })).toBe('/repo/out')
  })
})
