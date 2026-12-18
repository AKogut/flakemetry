import type { PrismaClient } from '@flakemetry/db'
import { describe, expect, it } from 'vitest'

import { recordExportFailure } from '../data-request'

interface Update {
  where: { id: string }
  data: { status: string; error: string }
}

const databaseBackAfter = (
  failures: number,
): { prisma: PrismaClient; calls: () => number; saved: Update[] } => {
  let calls = 0
  const saved: Update[] = []
  const prisma = {
    dataRequest: {
      update: async (update: Update) => {
        calls += 1
        if (calls <= failures) throw new Error('the database is still away')
        saved.push(update)
      },
    },
  } as unknown as PrismaClient
  return { prisma, calls: () => calls, saved }
}

describe('recordExportFailure', () => {
  it('waits for the database that broke the export to come back', async () => {
    const { prisma, calls, saved } = databaseBackAfter(2)

    await recordExportFailure(prisma, 'export-1', 'it broke', [1, 1, 1])

    expect(calls()).toBe(3)
    expect(saved).toMatchObject([
      { where: { id: 'export-1' }, data: { status: 'failed', error: 'it broke' } },
    ])
  })

  it('gives up without an error when the database stays away', async () => {
    const { prisma, calls, saved } = databaseBackAfter(Infinity)

    await expect(
      recordExportFailure(prisma, 'export-1', 'it broke', [1, 1]),
    ).resolves.toBeUndefined()

    expect(calls()).toBe(3)
    expect(saved).toEqual([])
  })
})
