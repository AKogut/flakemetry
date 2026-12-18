import { describe, expect, it } from 'vitest'

import { progressOf, type ReportedRuns, type UnreportedBatch } from '../commit-progress'

const START = new Date('2026-12-18T10:00:00Z')
const LATER = new Date('2026-12-18T10:05:00Z')

const shard = (
  shardIndex: number | null,
  shardTotal: number | null,
  variant: string | null = null,
) => ({
  shardIndex,
  shardTotal,
  variant,
})

const reported = (
  runs: ReportedRuns['runs'],
  latest: Partial<ReportedRuns['latest']> = {},
): ReportedRuns => ({
  latest: {
    ...runs[0]!,
    ciRunId: '9001',
    idempotencyKey: 'github_actions-9001-1',
    startedAt: START,
    ...latest,
  },
  runs,
})

const batch = (overrides: Partial<UnreportedBatch> = {}): UnreportedBatch => ({
  ...shard(null, null),
  state: 'queued',
  ciRunId: '9001',
  idempotencyKey: 'github_actions-9001-1-batch',
  arrivedAt: LATER,
  ...overrides,
})

describe('progressOf', () => {
  it('has nothing to wait for when a project does not use shards', () => {
    expect(progressOf([], reported([shard(null, null)]))).toEqual({
      complete: true,
      waiting: false,
      queuedBatches: 0,
      failedBatches: 0,
      missingShards: [],
      reason: null,
    })
  })

  it('waits for a batch in the queue, also when it is of another CI run of the commit', () => {
    const progress = progressOf([batch({ ciRunId: '9002' })], reported([shard(null, null)]))

    expect(progress).toMatchObject({ complete: false, waiting: true, queuedBatches: 1 })
    expect(progress.reason).toBe('1 batch is still in the queue')
  })

  it('names the shards that have not come, and not the one in the queue', () => {
    const progress = progressOf([batch(shard(2, 4))], reported([shard(1, 4)]))

    expect(progress.missingShards).toEqual([
      { variant: null, total: 4, missing: [3, 4], missingCount: 2 },
    ])
    expect(progress.reason).toBe('1 batch is still in the queue, shards 3, 4 of 4 have not arrived')
  })

  it('is complete once every shard is processed, in any order and with a repeat', () => {
    const runs = [shard(3, 3), shard(1, 3), shard(2, 3), shard(1, 3)]

    expect(progressOf([], reported(runs)).complete).toBe(true)
  })

  it('counts the shards of each variant on their own', () => {
    const runs = [shard(1, 2, 'chromium'), shard(2, 2, 'chromium'), shard(1, 2, 'webkit')]

    expect(progressOf([], reported(runs)).reason).toBe('shard 2 of 2 (webkit) has not arrived')
  })

  it('does not wait for a shard whose batch could not be processed, but says so', () => {
    const progress = progressOf(
      [batch({ ...shard(2, 2), state: 'failed' })],
      reported([shard(1, 2)]),
    )

    expect(progress).toMatchObject({ complete: false, waiting: false, failedBatches: 1 })
    expect(progress.missingShards).toEqual([])
    expect(progress.reason).toBe('1 batch could not be processed')
  })

  it('forgets a failed shard that was run again', () => {
    const failed = batch({ ...shard(2, 2), state: 'failed' })

    expect(progressOf([failed], reported([shard(1, 2), shard(2, 2)])).complete).toBe(true)
  })

  it('forgets a failed batch of an earlier CI run', () => {
    const failed = batch({ state: 'failed', ciRunId: '9000' })

    expect(progressOf([failed], reported([shard(null, null)])).complete).toBe(true)
  })

  it('counts a failed batch from outside CI only when it came after the run started', () => {
    const local = { ciRunId: null, idempotencyKey: 'local-1' }
    const run = reported([shard(null, null)], local)
    const failed = (arrivedAt: Date) => batch({ ...local, state: 'failed', arrivedAt })

    expect(progressOf([failed(new Date('2026-12-18T09:00:00Z'))], run).complete).toBe(true)
    expect(progressOf([failed(LATER)], run).failedBatches).toBe(1)
  })

  it('answers at once for a run that claims two billion shards', () => {
    const progress = progressOf([], reported([shard(1, 2_000_000_000)]))

    expect(progress.missingShards[0]?.missing).toHaveLength(20)
    expect(progress.missingShards[0]?.missingCount).toBe(1_999_999_999)
    expect(progress.reason).toContain('21 and others of 2000000000 have not arrived')
  })

  it('tells what is in the queue when no run is processed yet', () => {
    const progress = progressOf([batch(shard(1, 2)), batch(shard(2, 2))], null)

    expect(progress).toMatchObject({ queuedBatches: 2, missingShards: [], waiting: true })
  })
})
