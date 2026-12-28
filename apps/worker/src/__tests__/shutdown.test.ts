import type { IngestionQueue, OtlpStaging, PrismaClient } from '@flakemetry/db'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createWorker } from '../runner'

const BATCH_SIZE = 5

const backlog = (onTake: (taken: number) => void) => {
  let taken = 0
  const queue = {
    visibilityTimeoutMs: 1_000,
    dequeue: async () => {
      taken += 1
      onTake(taken)
      return [{ id: `job-${taken}`, payload: {}, createdAt: new Date() }]
    },
    complete: async () => undefined,
    fail: async () => 'retry' as const,
  }
  return { queue: queue as unknown as IngestionQueue, taken: () => taken }
}

const workerFor = (queue: IngestionQueue) =>
  createWorker({} as PrismaClient, queue, {
    batchSize: BATCH_SIZE,
    provider: null,
    staging: {} as OtlpStaging,
  })

describe('a worker that is told to stop', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('finishes the job it has and leaves the rest of the backlog to the others', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const { queue, taken } = backlog((count) => {
      if (count === 2) worker.stop()
    })
    const worker = workerFor(queue)

    await worker.start()
    await worker.drain()

    expect(taken()).toBe(2)
  })

  it('takes a whole batch when nobody stops it', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const { queue, taken } = backlog(() => undefined)

    await workerFor(queue).tick()

    expect(taken()).toBe(BATCH_SIZE)
  })
})
