import { type IngestRunBatch, MAX_EXECUTIONS_PER_BATCH } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import {
  fitIdempotencyKey,
  planParts,
  splitBatch,
  splitForStorage,
  type SplittableRun,
} from '../parts'

type Attempt = SplittableRun['executions'][number]

const passed: Attempt = { status: 'pass' }

const run = (
  executions: readonly Attempt[],
  overrides: Partial<SplittableRun> = {},
): SplittableRun => ({
  idempotencyKey: 'gh-9000001-1',
  ciRunId: '9000001',
  status: 'passed',
  executions,
  ...overrides,
})

const indicesOf = (executions: readonly Attempt[], maxExecutions: number): number[][] =>
  planParts(run(executions), { maxExecutions }).map((part) => part.indices)

describe('planParts', () => {
  it('leaves a run of exactly the limit whole, under its own key', () => {
    const executions = Array.from({ length: MAX_EXECUTIONS_PER_BATCH }, () => passed)

    const parts = planParts(run(executions, { ciRunId: null }))

    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatchObject({ idempotencyKey: 'gh-9000001-1', ciRunId: null })
  })

  it('cuts a run one over the limit in two and loses nothing', () => {
    const executions = Array.from({ length: MAX_EXECUTIONS_PER_BATCH + 1 }, () => passed)

    const parts = planParts(run(executions))

    expect(parts.map((part) => part.indices.length)).toEqual([MAX_EXECUTIONS_PER_BATCH, 1])
    expect(parts.flatMap((part) => part.indices)).toEqual([...executions.keys()])
  })

  it('keeps every attempt of a test in one part, wherever the attempts were recorded', () => {
    const executions: Attempt[] = [
      { status: 'fail' },
      passed,
      passed,
      { status: 'fail' },
      { status: 'fail', retryOfIndex: 3 },
      { status: 'flaky', retryOfIndex: 0 },
      { status: 'flaky', retryOfIndex: 4 },
    ]

    expect(indicesOf(executions, 4)).toEqual([
      [0, 1, 2, 5],
      [3, 4, 6],
    ])
  })

  it('gives each part its own key and all of them one CI run', () => {
    const parts = planParts(run([passed, passed, passed]), { maxExecutions: 1 })

    expect(parts.map((part) => part.idempotencyKey)).toEqual([
      'gh-9000001-1-part1',
      'gh-9000001-1-part2',
      'gh-9000001-1-part3',
    ])
    expect(new Set(parts.map((part) => part.ciRunId))).toEqual(new Set(['9000001']))
  })

  it('ties the parts of a run outside CI together by its key', () => {
    const local = run([passed, passed], { idempotencyKey: 'local-00000001', ciRunId: null })

    const parts = planParts(local, { maxExecutions: 1 })

    expect(parts.map((part) => part.ciRunId)).toEqual(['local-00000001', 'local-00000001'])
  })

  it('calls failed the part that holds the failure', () => {
    const parts = planParts(run([passed, { status: 'fail' }], { status: 'failed' }), {
      maxExecutions: 1,
    })

    expect(parts.map((part) => part.status)).toEqual(['passed', 'failed'])
  })

  it('does not call failed a part whose failed attempt passed on a retry', () => {
    const parts = planParts(
      run([{ status: 'fail' }, { status: 'flaky', retryOfIndex: 0 }, { status: 'fail' }], {
        status: 'failed',
      }),
      { maxExecutions: 2 },
    )

    expect(parts.map((part) => part.status)).toEqual(['passed', 'failed'])
  })

  it('keeps every part of a passed run passed, also the one with a failed first attempt', () => {
    const parts = planParts(
      run([{ status: 'fail' }, { status: 'flaky', retryOfIndex: 0 }, passed]),
      { maxExecutions: 2 },
    )

    expect(parts.map((part) => part.status)).toEqual(['passed', 'passed'])
  })

  it('calls every part failed when the run failed and every test recovered', () => {
    const parts = planParts(
      run([{ status: 'fail' }, { status: 'flaky', retryOfIndex: 0 }, passed], {
        status: 'failed',
      }),
      { maxExecutions: 2 },
    )

    expect(parts.map((part) => part.status)).toEqual(['failed', 'failed'])
  })

  it('calls every part failed when the run failed and no test says why', () => {
    const parts = planParts(run([passed, passed], { status: 'failed' }), { maxExecutions: 1 })

    expect(parts.map((part) => part.status)).toEqual(['failed', 'failed'])
  })
})

const batch = (executions: readonly Attempt[]): IngestRunBatch => ({
  contractVersion: '0.1.0',
  idempotencyKey: 'gh-9000001-1',
  resource: {
    ciProvider: 'github_actions',
    commitSha: 'a1b2c3d',
    branch: 'main',
    trigger: 'push',
    shardIndex: 2,
    shardTotal: 4,
  },
  run: { status: 'passed', startedAt: new Date(0) },
  executions: executions.map((execution, index) => ({
    filePath: 'a.spec.ts',
    suite: '',
    title: `test ${index}`,
    attempt: 1,
    startedAt: new Date(0),
    durationMs: 1,
    ...execution,
  })),
})

describe('splitBatch', () => {
  it('points a retry at its first attempt by the place it has in the part', () => {
    const { parts } = splitBatch(
      batch([passed, passed, { status: 'fail' }, { status: 'flaky', retryOfIndex: 2 }]),
      { maxExecutions: 2 },
    )
    const second = parts[1]

    expect(second?.executions.map(({ title, retryOfIndex }) => [title, retryOfIndex])).toEqual([
      ['test 2', undefined],
      ['test 3', 0],
    ])
  })

  it('leaves the shard as it was, because a part is not a shard', () => {
    const { parts } = splitBatch(batch([passed, passed]), { maxExecutions: 1 })

    expect(parts.map(({ resource }) => [resource.shardIndex, resource.shardTotal])).toEqual([
      [2, 4],
      [2, 4],
    ])
  })
})

describe('splitForStorage', () => {
  it('leaves a run within the limit as it is', () => {
    const whole = batch(Array.from({ length: MAX_EXECUTIONS_PER_BATCH }, () => passed))
    expect(splitForStorage(whole)).toEqual([whole])
  })

  it('cuts a larger run into parts of one CI run that can all be stored', () => {
    const parts = splitForStorage(
      batch(Array.from({ length: MAX_EXECUTIONS_PER_BATCH * 2 + 1 }, () => passed)),
    )
    expect(parts.map(({ executions }) => executions.length)).toEqual([
      MAX_EXECUTIONS_PER_BATCH,
      MAX_EXECUTIONS_PER_BATCH,
      1,
    ])
    expect(new Set(parts.map(({ resource }) => resource.ciRunId))).toEqual(
      new Set(['gh-9000001-1']),
    )
  })

  it('refuses one test with more attempts than can be stored', () => {
    const retries = Array.from({ length: MAX_EXECUTIONS_PER_BATCH }, () => ({
      ...passed,
      retryOfIndex: 0,
    }))
    expect(() => splitForStorage(batch([passed, ...retries]))).toThrow(
      'one test has more than 5000 attempts, which is the most that can be stored',
    )
  })
})

describe('fitIdempotencyKey', () => {
  it('leaves a key the contract takes alone', () => {
    expect(fitIdempotencyKey('release-2026-12')).toBe('release-2026-12')
  })

  it('makes a short key long enough, the same way every time and in the pytest plugin', () => {
    expect(fitIdempotencyKey('run-1')).toBe('run-1-4e65d3fbe8ad')
  })

  it('shortens a long key and still tells two of them apart', () => {
    const [first, second] = ['a', 'b'].map((end) =>
      fitIdempotencyKey(`${'x'.repeat(200)}${end}`, '-part1'),
    )

    expect(first).toHaveLength(128)
    expect(first).toMatch(/-part1$/)
    expect(first).not.toBe(second)
  })
})
