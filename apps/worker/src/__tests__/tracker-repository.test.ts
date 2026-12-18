import { randomUUID } from 'node:crypto'

import { createPrismaClient } from '@flakemetry/db'
import { createTrackerFor } from '@flakemetry/notify'
import { trackerTestMarker } from '@flakemetry/queries'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { syncProjectTracker } from '../tracker'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const NOW = new Date('2026-12-18T12:00:00Z')
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)

const NUMBER = '12'
const OLD = 'acme/web'
const NEW = 'acme/shop'
const urlIn = (repository: string, number = NUMBER): string =>
  `https://github.com/${repository}/issues/${number}`

interface Issue {
  body: string
  state: string
}

interface Answer {
  status: number
  body: unknown
}

const createGithub = (repository: string) => {
  const issues = new Map<string, Issue>()
  const refusals = new Map<string, number>()
  const writes: string[] = []

  const answer = (method: string, path: string, sent: Partial<Issue>): Answer => {
    const number = /^\/issues\/(\d+)/.exec(path)?.[1]
    const refused = refusals.get(number ?? '')
    if (refused) return { status: refused, body: {} }
    if (method !== 'GET') writes.push(`${method} ${path}`)

    if (!number) {
      if (method === 'GET') return { status: 200, body: [] }
      const created = String(100 + issues.size)
      issues.set(created, { body: sent.body ?? '', state: 'open' })
      return {
        status: 201,
        body: { number: Number(created), html_url: urlIn(repository, created) },
      }
    }
    const issue = issues.get(number)
    if (!issue) return { status: 404, body: {} }
    if (method === 'PATCH') Object.assign(issue, sent)
    return {
      status: 200,
      body: { number: Number(number), html_url: urlIn(repository, number), body: issue.body },
    }
  }

  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace(`/repos/${repository}`, '')
    const sent = JSON.parse((init.body as string | undefined) ?? '{}') as Partial<Issue>
    const { status, body } = answer(init.method ?? 'GET', path, sent)
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch

  return {
    issues,
    refusals,
    writes,
    provider: createTrackerFor({ repository, token: 'test-token', fetchImpl }),
  }
}

type Github = ReturnType<typeof createGithub>

describe.skipIf(!hasDb)('the issue of a test and the repository of its project', () => {
  let tenant: { orgId: string; projectId: string }
  let testIdentityId: string
  let github: Github

  const addTest = async (flaky: boolean): Promise<string> => {
    const identity = await prisma.testIdentity.create({
      data: {
        ...tenant,
        fingerprint: randomUUID(),
        filePath: 'e2e/login.spec.ts',
        suite: 'auth',
        title: 'logs in',
      },
    })
    await prisma.flakyScore.create({
      data: {
        ...tenant,
        testIdentityId: identity.id,
        score: flaky ? 0.86 : 0.1,
        flipRate: 0.4,
        passOnRerunRate: 0.85,
        sameShaVariance: 0.6,
        entropy: 0.9,
        failIsolation: 0.8,
        reasonCodes: [],
        quarantineCandidate: flaky,
        modelVersion: '0.6.0',
      },
    })
    await prisma.testHealthEvent.create({
      data: {
        ...tenant,
        testIdentityId: identity.id,
        kind: flaky ? 'flaked' : 'stabilized',
        createdAt: daysAgo(10),
      },
    })
    return identity.id
  }

  const record = (id: string | null, url: string, over: { supersededById?: string } = {}) =>
    prisma.trackerIssue.create({
      data: { ...tenant, testIdentityId: id, externalId: NUMBER, url, lastScore: 0.5, ...over },
    })

  const sweep = () =>
    syncProjectTracker(prisma, tenant.projectId, {
      provider: github.provider,
      env: { FLAKEMETRY_TRACKER_TOKEN: 'test-token' },
      now: NOW,
    })

  const recorded = () =>
    prisma.trackerIssue.findUnique({
      where: { testIdentityId },
      select: { externalId: true, url: true, state: true },
    })

  beforeEach(async () => {
    const slug = `tracker-${randomUUID().slice(0, 8)}`
    const org = await prisma.org.create({ data: { name: slug, slug } })
    const project = await prisma.project.create({
      data: { orgId: org.id, name: slug, slug, repository: NEW },
    })
    tenant = { orgId: org.id, projectId: project.id }
    await prisma.projectPolicy.create({
      data: { ...tenant, trackerEnabled: true, trackerAfterDays: 3, trackerRecoveryDays: 7 },
    })
    github = createGithub(NEW)
  })

  afterAll(() => prisma.$disconnect())

  it.each([
    ['a flaky test', true],
    ['a test that recovered', false],
  ])(
    'leaves the issue with the same number in another repository alone, for %s',
    async (_, flaky) => {
      testIdentityId = await addTest(flaky)
      await record(testIdentityId, urlIn(OLD))
      const stranger = { body: 'Please add a dark theme', state: 'open' }
      github.issues.set(NUMBER, { ...stranger })

      expect(await sweep()).toMatchObject({ updated: 0, closed: 0, failed: 0 })

      expect(github.issues.get(NUMBER)).toEqual(stranger)
      expect(github.writes).toEqual([])
      expect(await recorded()).toBeNull()
    },
  )

  it('leaves the issue of another test alone', async () => {
    testIdentityId = await addTest(false)
    await record(testIdentityId, urlIn(OLD))
    const other = { body: `${trackerTestMarker(randomUUID())}\nflaky`, state: 'open' }
    github.issues.set(NUMBER, { ...other })

    await sweep()

    expect(github.issues.get(NUMBER)).toEqual(other)
    expect(github.writes).toEqual([])
  })

  it('files a new issue in the new repository with the next sweep', async () => {
    testIdentityId = await addTest(true)
    await record(testIdentityId, urlIn(OLD))

    await sweep()
    expect(await sweep()).toMatchObject({ opened: 1, failed: 0 })

    expect(await recorded()).toEqual({ externalId: '100', url: urlIn(NEW, '100'), state: 'open' })
  })

  it('goes on with the issue of a repository that was renamed', async () => {
    testIdentityId = await addTest(false)
    await record(testIdentityId, urlIn(OLD))
    github.issues.set(NUMBER, {
      body: `${trackerTestMarker(testIdentityId)}\nflaky`,
      state: 'open',
    })

    expect(await sweep()).toMatchObject({ closed: 1, failed: 0 })

    expect(github.issues.get(NUMBER)?.state).toBe('closed')
    expect(await recorded()).toEqual({ externalId: NUMBER, url: urlIn(NEW), state: 'closed' })
  })

  it('files a new issue after the old one was deleted', async () => {
    testIdentityId = await addTest(true)
    await record(testIdentityId, urlIn(NEW))
    github.refusals.set(NUMBER, 410)

    expect(await sweep()).toMatchObject({ opened: 0, failed: 0 })
    expect(await recorded()).toBeNull()
    expect(await sweep()).toMatchObject({ opened: 1, failed: 0 })
  })

  it.each([
    ['the token no longer reads the repository', urlIn(NEW), 404],
    ['the token was revoked', urlIn(OLD), 401],
    ['the tracker is down', urlIn(OLD), 502],
  ])('keeps the record when %s', async (_, url, status) => {
    testIdentityId = await addTest(true)
    await record(testIdentityId, url)
    github.refusals.set(NUMBER, status)

    expect(await sweep()).toMatchObject({ updated: 0, failed: 1 })

    expect(await recorded()).toEqual({ externalId: NUMBER, url, state: 'open' })
  })

  it('does not close a superseded issue in another repository', async () => {
    testIdentityId = await addTest(true)
    const continued = await prisma.trackerIssue.create({
      data: { ...tenant, testIdentityId, externalId: '13', url: urlIn(NEW, '13'), lastScore: 0.86 },
    })
    await record(null, urlIn(OLD), { supersededById: continued.id })
    github.issues.set(NUMBER, { body: 'Please add a dark theme', state: 'open' })

    await sweep()

    expect(github.writes).toEqual([])
  })
})
