import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { MembershipRole } from '@prisma/client'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createPrismaClient } from '../index'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const runSeed = (...args: string[]) =>
  execFileSync('pnpm', ['exec', 'tsx', join(packageRoot, 'prisma', 'seed.ts'), ...args], {
    cwd: packageRoot,
    encoding: 'utf8',
    env: { ...process.env },
  })

// Each case shells out to the real seed script, which takes a couple of seconds,
// and one of them runs it twice.
describe.skipIf(!hasDb)('demo seed', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await prisma.membership.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
    await prisma.user.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('seeds the demo dataset into an empty database', async () => {
    runSeed()

    expect(await prisma.org.count()).toBe(1)
    expect(await prisma.run.count()).toBeGreaterThan(0)
    expect(await prisma.testExecution.count()).toBeGreaterThan(0)
  })

  it('dates its history over the two weeks before it is loaded, so every dashboard window has runs', async () => {
    runSeed()

    const { _min, _max } = await prisma.run.aggregate({
      _min: { startedAt: true },
      _max: { startedAt: true },
    })
    const daysAgo = (date: Date | null) => (Date.now() - (date?.getTime() ?? 0)) / 86_400_000

    expect(daysAgo(_max.startedAt)).toBeGreaterThan(0)
    expect(daysAgo(_max.startedAt)).toBeLessThan(1.25)
    expect(daysAgo(_min.startedAt)).toBeLessThan(14)
    expect(daysAgo(_min.startedAt)).toBeGreaterThan(7)
  })

  it('leaves an already-populated database alone', async () => {
    const org = await prisma.org.create({ data: { name: 'Real', slug: `real-${Date.now()}` } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })

    // The docker-compose migrate step runs this on every `up`, so an unguarded
    // seed would wipe everything the user ingested between restarts.
    const output = runSeed()
    expect(output).toContain('leaving it untouched')

    expect(await prisma.project.findUnique({ where: { id: project.id } })).not.toBeNull()
    expect(await prisma.org.count()).toBe(1)
  })

  it('keeps a signed-in member attached across a restart', async () => {
    runSeed()
    const org = await prisma.org.findFirstOrThrow()
    const user = await prisma.user.create({
      data: { name: 'tester', email: `tester-${Date.now()}@example.test` },
    })
    await prisma.membership.create({ data: { userId: user.id, orgId: org.id, role: 'owner' } })

    runSeed()

    // Deleting the org cascades the membership away, locking the tester out of an
    // instance they can no longer repair from the dashboard.
    expect(await prisma.membership.count({ where: { userId: user.id } })).toBe(1)
  })

  it('resets the database when the reset is asked for explicitly', async () => {
    const stale = await prisma.org.create({ data: { name: 'Stale', slug: `stale-${Date.now()}` } })

    runSeed('--force')

    expect(await prisma.org.findUnique({ where: { id: stale.id } })).toBeNull()
    expect(await prisma.org.count()).toBe(1)
  })

  it('keeps the members of the workspace a reset replaces, with their roles', async () => {
    const [first, second] = await Promise.all(
      ['first', 'second'].map((slug) => prisma.org.create({ data: { name: slug, slug } })),
    )
    const join = (name: string, ...memberships: { orgId: string; role: MembershipRole }[]) =>
      prisma.user.create({ data: { name, memberships: { create: memberships } } })
    await join('owner', { orgId: first!.id, role: 'owner' })
    await join('viewer', { orgId: first!.id, role: 'viewer' })
    await join('both', { orgId: first!.id, role: 'viewer' }, { orgId: second!.id, role: 'admin' })
    await join('outsider')

    runSeed('--force')

    const { slug, memberships } = await prisma.org.findFirstOrThrow({
      include: { memberships: { include: { user: true }, orderBy: { user: { name: 'asc' } } } },
    })
    expect(slug).toBe('acme')
    expect(memberships.map(({ user, role }) => [user.name, role])).toEqual([
      ['both', 'admin'],
      ['owner', 'owner'],
      ['viewer', 'viewer'],
    ])
  })
})

describe('demo seed without DATABASE_URL', () => {
  it('stops at once and names the variable', () => {
    const { status, stderr } = spawnSync(
      'pnpm',
      ['exec', 'tsx', join(packageRoot, 'prisma', 'seed.ts'), '--force'],
      {
        cwd: packageRoot,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: undefined, PGHOST: '127.0.0.1', PGPORT: '1' },
        timeout: 30_000,
      },
    )

    expect(stderr).toContain('DATABASE_URL is not set')
    expect(status).toBe(1)
  }, 40_000)
})
