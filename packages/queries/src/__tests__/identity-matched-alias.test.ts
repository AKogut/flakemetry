import { createPrismaClient } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { mergeIdentities, splitIdentity, unmergeIdentity } from '../identity'
import { applyHistoricalRestitch, planHistoricalRestitch } from '../restitch'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const dayAt = (day: number): Date => new Date(Date.UTC(2026, 10, day, 10))

describe.skipIf(!hasDb)('how an execution was matched, after its history moves', () => {
  let tenant = { orgId: '', projectId: '' }

  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({ data: { name: 'Acme', slug: 'acme' } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: 'Web', slug: 'web' },
    })
    tenant = { orgId: org.id, projectId: project.id }
  })

  afterAll(() => prisma.$disconnect())

  const createTest = async (
    fingerprint: string,
    executions: Record<string, string | null> = {},
    stitchedOn: Record<string, number> = {},
    title = `title of ${fingerprint}`,
  ) => {
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint,
        filePath: 'src/cart.test.ts',
        suite: 'cart',
        title,
        aliases: Object.keys(stitchedOn),
        firstSeenAt: dayAt(1),
        lastSeenAt: dayAt(1),
        stitches: {
          create: Object.entries(stitchedOn).map(([alias, day]) => ({
            ...tenant,
            level: 'L2',
            fromFingerprint: alias,
            fromFilePath: 'src/cart.test.ts',
            fromTitle: title,
            toFilePath: `src/${alias}.test.ts`,
            toTitle: title,
            runStartedAt: dayAt(day),
            createdAt: dayAt(day),
          })),
        },
      },
    })
    for (const [label, matchedAlias] of Object.entries(executions)) {
      await execute(identity.id, label, matchedAlias)
    }
    return identity.id
  }

  const execute = async (testIdentityId: string, label: string, matchedAlias: string | null) => {
    const startedAt = dayAt(Number(label.split(' ')[0]))
    await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: label,
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'passed',
        startedAt,
        executions: {
          create: {
            ...tenant,
            testIdentityId,
            ordinal: 0,
            status: 'pass',
            durationMs: 10,
            startedAt,
            matchedAlias,
          },
        },
      },
    })
  }

  const executionsOf = async (testIdentityId: string) =>
    Object.fromEntries(
      (
        await prisma.testExecution.findMany({
          where: { testIdentityId },
          select: { matchedAlias: true, run: { select: { idempotencyKey: true } } },
        })
      ).map(({ matchedAlias, run }) => [run.idempotencyKey, matchedAlias]),
    )

  it('splits by the alias where it is known, and by date where it is not', async () => {
    const source = await createTest(
      'own',
      {
        '2 before': null,
        '3 own': '',
        '4 alias before the stitch': 'alias',
        '6 own after the stitch': '',
        '7 older alias': 'older',
        '8 alias': 'alias',
        '9 unknown': null,
      },
      { older: 3, alias: 5 },
    )

    const outcome = await splitIdentity(prisma, {
      ...tenant,
      sourceIdentityId: source,
      fingerprint: 'alias',
    })

    expect(outcome).toMatchObject({ status: 'split', movedExecutions: 3 })
    if (outcome.status !== 'split') return
    expect(await executionsOf(source)).toEqual({
      '2 before': null,
      '3 own': '',
      '6 own after the stitch': '',
      '7 older alias': 'older',
    })
    expect(await executionsOf(outcome.targetIdentityId)).toEqual({
      '4 alias before the stitch': '',
      '8 alias': '',
      '9 unknown': null,
    })
  })

  it('carries over a merge and back through its undo, with the runs that came in between', async () => {
    const target = await createTest('target', { '2 target': '' })
    const source = await createTest(
      'source',
      { '3 source': '', '4 alias': 'alias', '5 unknown': null },
      { alias: 4 },
    )
    await mergeIdentities(prisma, {
      ...tenant,
      targetIdentityId: target,
      sourceIdentityId: source,
    })
    expect(await executionsOf(target)).toEqual({
      '2 target': '',
      '3 source': 'source',
      '4 alias': 'alias',
      '5 unknown': null,
    })

    await execute(target, '6 target', '')
    await execute(target, '7 source', 'source')
    await execute(target, '8 alias', 'alias')
    await execute(target, '9 unknown', null)
    const outcome = await unmergeIdentity(prisma, { ...tenant, targetIdentityId: target })

    expect(outcome).toMatchObject({ status: 'unmerged', restoredExecutions: 5 })
    if (outcome.status !== 'unmerged') return
    expect(await executionsOf(target)).toEqual({
      '2 target': '',
      '6 target': '',
      '9 unknown': null,
    })
    expect(await executionsOf(outcome.restoredIdentityId)).toEqual({
      '3 source': '',
      '4 alias': 'alias',
      '5 unknown': null,
      '7 source': '',
      '8 alias': 'alias',
    })
  })

  it('names the merged test when the restitch command joins a rename', async () => {
    const before = await createTest('before', { '1 before': '' }, {}, 'adds one item')
    const after = await createTest('after', { '2 after': '' }, {}, 'adds one item again')
    await prisma.testIdentity.update({
      where: { id: after },
      data: { firstSeenAt: dayAt(2), lastSeenAt: dayAt(2) },
    })
    const candidates = await planHistoricalRestitch(prisma, tenant.projectId)
    const report = await applyHistoricalRestitch(prisma, tenant.orgId, tenant.projectId, candidates)

    expect(report.restitched).toBe(1)
    expect(await executionsOf(after)).toEqual({ '1 before': 'before', '2 after': '' })
    expect(await executionsOf(before)).toEqual({})
  })

  it('still knows which stitches a person merged in after a later merge is undone', async () => {
    const outer = await createTest('outer')
    const middle = await createTest('middle', {}, { 'moved middle': 2 })
    const inner = await createTest('inner', {}, { 'moved inner': 2 })
    await mergeIdentities(prisma, {
      ...tenant,
      targetIdentityId: middle,
      sourceIdentityId: inner,
    })
    await mergeIdentities(prisma, {
      ...tenant,
      targetIdentityId: outer,
      sourceIdentityId: middle,
    })
    const outcome = await unmergeIdentity(prisma, { ...tenant, targetIdentityId: outer })
    if (outcome.status !== 'unmerged') throw new Error(outcome.reason)

    const stitches = await prisma.identityStitch.findMany({ orderBy: { fromFingerprint: 'asc' } })
    expect(
      stitches.map((stitch) => [
        stitch.fromFingerprint,
        stitch.testIdentityId,
        stitch.mergedFromIdentityId,
      ]),
    ).toEqual([
      ['inner', outcome.restoredIdentityId, inner],
      ['moved inner', outcome.restoredIdentityId, inner],
      ['moved middle', outcome.restoredIdentityId, null],
    ])
  })
})
