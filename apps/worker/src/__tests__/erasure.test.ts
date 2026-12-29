import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'
import { requestErasure } from '@flakemetry/queries'
import { createMemoryObjectStore, projectArtifactPrefix } from '@flakemetry/storage'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { LATE_UPLOAD_WINDOW_MS, removeLateUploads, runErasureSweep } from '../erasure'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const seed = async () => {
  const slug = `erase-${randomUUID().slice(0, 8)}`
  const org = await prisma.org.create({ data: { name: slug, slug } })
  const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug } })
  await prisma.run.create({
    data: {
      orgId: org.id,
      projectId: project.id,
      idempotencyKey: randomUUID(),
      commitSha: 'abc1234',
      branch: 'main',
      ciProvider: 'local',
      trigger: 'manual',
      status: 'passed',
      startedAt: new Date(),
    },
  })

  const prefix = projectArtifactPrefix(org.id, project.id)
  const { id } = await requestErasure(prisma, {
    target: { kind: 'project', id: project.id, orgId: org.id, artifactPrefix: prefix },
    subject: `project "Web" (${slug})`,
    actor: 'owner@example.com',
  })

  return { requestId: id, orgId: org.id, projectId: project.id, prefix }
}

describe.skipIf(!hasDb)('erasure sweep', () => {
  beforeEach(async () => {
    await prisma.dataRequest.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('erases what was requested and marks the record complete', async () => {
    const target = await seed()
    const store = createMemoryObjectStore()
    await store.put(`${target.prefix}run/r/0/shot.png`, new Uint8Array([1]), 'image/png')

    const result = await runErasureSweep(prisma, store)

    expect(result).toEqual({ completed: 1, failed: 0 })
    expect(await prisma.project.count({ where: { id: target.projectId } })).toBe(0)
    expect(await store.list(target.prefix)).toEqual([])

    const record = await prisma.dataRequest.findUnique({ where: { id: target.requestId } })
    expect(record?.status).toBe('completed')
    expect(record?.artifactCount).toBe(1)
    expect(record?.rowCount).toBeGreaterThan(0)
  })

  it('has nothing to do when no deletion was requested', async () => {
    expect(await runErasureSweep(prisma, null)).toEqual({ completed: 0, failed: 0 })
  })

  it('does not run the same request twice', async () => {
    await seed()

    const first = await runErasureSweep(prisma, null)
    const second = await runErasureSweep(prisma, null)

    expect(first.completed).toBe(1)
    expect(second).toEqual({ completed: 0, failed: 0 })
  })

  it('claims a request only when it gets to it, and shows that it is still at work', async () => {
    await seed()
    await seed()
    const memory = createMemoryObjectStore()
    const seen: { status: string; startedAt: Date | null }[][] = []
    const look = () =>
      prisma.dataRequest.findMany({
        orderBy: { createdAt: 'asc' },
        select: { status: true, startedAt: true },
      })
    const startOf = (requests: Awaited<ReturnType<typeof look>>): number =>
      requests[0]?.startedAt?.getTime() ?? 0
    const slow = {
      ...memory,
      list: async (prefix: string) => {
        if (seen.length === 0) {
          const before = await look()
          seen.push(before)
          await vi.waitFor(
            async () => {
              const after = await look()
              expect(after[0]?.startedAt?.getTime()).toBeGreaterThan(startOf(before))
              seen.push(after)
            },
            { timeout: 10_000, interval: 20 },
          )
        }
        return memory.list(prefix)
      },
    }

    const result = await runErasureSweep(prisma, slow, undefined, 20)

    expect(result).toEqual({ completed: 2, failed: 0 })
    expect(seen).toHaveLength(2)
    expect(seen[0]?.map(({ status }) => status)).toEqual(['running', 'pending'])
  })

  it('says so loudly when data survived the erasure', async () => {
    const target = await seed()
    const notices: string[] = []
    const stubborn = {
      name: 'stubborn',
      list: async () => [{ key: `${target.prefix}stuck.png`, size: 1, lastModified: new Date() }],
      remove: async () => undefined,
      presignUpload: async () => '',
      presignDownload: async () => '',
      put: async () => undefined,
    }

    const result = await runErasureSweep(prisma, stubborn, (message) => notices.push(message))

    // A tenant told their data was deleted while some of it is still in the bucket is the
    // one outcome that must never pass quietly.
    expect(result).toEqual({ completed: 0, failed: 1 })
    expect(notices[0]).toContain('left data behind')

    const record = await prisma.dataRequest.findUnique({ where: { id: target.requestId } })
    expect(record?.status).toBe('failed')
    expect(record?.residue).toMatchObject({ artifacts: 1 })
  })

  describe('an upload that arrives after the erasure', () => {
    const lateBy = async (delayMs: number) => {
      const target = await seed()
      const other = await prisma.org.create({ data: { name: 'Other', slug: randomUUID() } })
      const kept = `${projectArtifactPrefix(other.id, randomUUID())}run/r/0/kept.png`
      const store = createMemoryObjectStore()
      await runErasureSweep(prisma, store)
      await store.put(`${target.prefix}run/r/0/late.png`, new Uint8Array([1]), 'image/png')
      await store.put(kept, new Uint8Array([1]), 'image/png')
      const notices: string[] = []

      const removed = await removeLateUploads(
        prisma,
        store,
        (message) => notices.push(message),
        new Date(Date.now() + delayMs),
      )

      const left = (await store.list('')).map(({ key }) => key)
      return { removed, notices, left, kept, late: `${target.prefix}run/r/0/late.png` }
    }

    it('is removed while an upload link of the erased project can still be in use', async () => {
      const { removed, notices, left, kept } = await lateBy(20 * 60 * 1000)

      expect(removed).toBe(1)
      expect(left).toEqual([kept])
      expect(notices).toEqual([expect.stringContaining('uploaded after the erasure of project')])
    })

    it('is not looked for once every link has long expired', async () => {
      const { removed, left, kept, late } = await lateBy(LATE_UPLOAD_WINDOW_MS + 60_000)

      expect(removed).toBe(0)
      expect(left.sort()).toEqual([kept, late].sort())
    })

    it('does not hide the others when the store fails for one', async () => {
      await seed()
      const target = await seed()
      const store = createMemoryObjectStore()
      await runErasureSweep(prisma, store)
      await store.put(`${target.prefix}late.png`, new Uint8Array([1]), 'image/png')
      const failing = {
        ...store,
        list: async (prefix: string) => {
          if (prefix !== target.prefix) throw new Error('store is away')
          return store.list(prefix)
        },
      }

      expect(await removeLateUploads(prisma, failing)).toBe(1)
    })
  })
})
