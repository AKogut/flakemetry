import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'

import { createPrismaClient, type PrismaClient } from '@flakemetry/db'
import type { FullConfig } from '@playwright/test'

import {
  type Account,
  ADDED_TESTS,
  type AddedRole,
  AUTH_DIR,
  FULL_HISTORY,
  MEMBER,
  OWNER,
  type Seeded,
  SEEDED_FILE,
  SEEDED_TITLES,
  type SeededRole,
} from './support/seeded'
import {
  BROWSER_ROOT_SPAN_ID,
  BROWSER_TEST_MS,
  BROWSER_TRACE_ID,
  browserStartSpans,
  regressionSpans,
  ROOT_SPAN_ID,
  TRACE_ID,
} from './support/trace'

const SESSION_COOKIE = 'authjs.session-token'
const SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000

const findDemoProject = async (prisma: PrismaClient) => {
  const project = await prisma.project.findFirst({
    where: { slug: 'web', org: { slug: 'acme' } },
    select: { id: true, orgId: true },
  })
  if (!project) {
    throw new Error(
      'The demo dataset is not in this database. Load it with `pnpm demo` and run the suite again.',
    )
  }
  return project
}

const findDemoTest = async (prisma: PrismaClient, projectId: string, title: string) => {
  const test = await prisma.testIdentity.findFirst({
    where: { projectId, title },
    select: { id: true },
  })
  if (!test) throw new Error(`The demo dataset has no test called "${title}". Run \`pnpm demo\`.`)
  return test.id
}

const signIn = async (
  prisma: PrismaClient,
  orgId: string,
  account: Account,
  hostname: string,
): Promise<void> => {
  const user = await prisma.user.upsert({
    where: { email: account.email },
    create: { name: account.name, email: account.email },
    update: { name: account.name },
  })
  await prisma.membership.upsert({
    where: { userId_orgId: { userId: user.id, orgId } },
    create: { userId: user.id, orgId, role: account.role },
    update: { role: account.role },
  })

  await prisma.session.deleteMany({ where: { userId: user.id } })
  const sessionToken = randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + SESSION_LIFETIME_MS)
  await prisma.session.create({ data: { sessionToken, userId: user.id, expires } })

  const storageState = {
    cookies: [
      {
        name: SESSION_COOKIE,
        value: sessionToken,
        domain: hostname,
        path: '/',
        expires: Math.floor(expires.getTime() / 1000),
        httpOnly: true,
        secure: false,
        sameSite: 'Lax' as const,
      },
    ],
    origins: [],
  }
  writeFileSync(account.storageState, JSON.stringify(storageState, null, 2))
}

const giveTheRegressionATrace = async (prisma: PrismaClient, projectId: string) => {
  const report = await prisma.rcaReport.findFirst({
    where: { projectId, executionId: { not: null } },
    select: {
      execution: { select: { id: true, startedAt: true, testIdentityId: true, durationMs: true } },
    },
  })
  const execution = report?.execution
  if (!execution) throw new Error('The demo dataset has no root-cause analysis. Run `pnpm demo`.')

  await prisma.testExecution.update({
    where: { id: execution.id },
    data: {
      otelTraceId: TRACE_ID,
      otelSpanId: ROOT_SPAN_ID,
      spans: regressionSpans(execution.startedAt),
    },
  })
  return execution
}

const ADDED_RUN_KEY = 'e2e-added-tests'
const DAY_MS = 24 * 60 * 60 * 1000
const MINUTE_MS = 60 * 1000

const addTestsWithOneAndAFullHistory = async (
  prisma: PrismaClient,
  tenant: { orgId: string; projectId: string },
) => {
  const earliest = await prisma.run.findFirst({
    where: { projectId: tenant.projectId, idempotencyKey: { not: ADDED_RUN_KEY } },
    orderBy: { startedAt: 'asc' },
    select: { startedAt: true, commitSha: true },
  })
  if (!earliest) throw new Error('The demo dataset has no runs. Run `pnpm demo`.')
  const startedAt = new Date(earliest.startedAt.getTime() - DAY_MS)

  const run = await prisma.run.upsert({
    where: {
      projectId_idempotencyKey: { projectId: tenant.projectId, idempotencyKey: ADDED_RUN_KEY },
    },
    create: {
      ...tenant,
      idempotencyKey: ADDED_RUN_KEY,
      commitSha: earliest.commitSha,
      branch: 'main',
      ciProvider: 'github_actions',
      trigger: 'push',
      status: 'passed',
      startedAt,
      finishedAt: new Date(startedAt.getTime() + FULL_HISTORY * MINUTE_MS),
    },
    update: {},
  })

  const identities = {} as Record<AddedRole, string>
  for (const [role, test] of Object.entries(ADDED_TESTS) as [
    AddedRole,
    (typeof ADDED_TESTS)[AddedRole],
  ][]) {
    const identity = await prisma.testIdentity.upsert({
      where: {
        projectId_fingerprint: {
          projectId: tenant.projectId,
          fingerprint: `e2e:${test.filePath}:${test.title}`,
        },
      },
      create: {
        ...tenant,
        fingerprint: `e2e:${test.filePath}:${test.title}`,
        filePath: test.filePath,
        suite: test.suite,
        title: test.title,
        firstSeenAt: run.startedAt,
        lastSeenAt: run.startedAt,
      },
      update: {},
    })
    identities[role] = identity.id
  }

  await prisma.testExecution.deleteMany({
    where: { testIdentityId: { in: Object.values(identities) } },
  })
  const once = await prisma.testExecution.create({
    data: {
      ...tenant,
      runId: run.id,
      testIdentityId: identities.once,
      status: 'pass',
      durationMs: BROWSER_TEST_MS,
      startedAt: run.startedAt,
      otelTraceId: BROWSER_TRACE_ID,
      otelSpanId: BROWSER_ROOT_SPAN_ID,
      spans: browserStartSpans(run.startedAt),
    },
  })
  await prisma.testExecution.createMany({
    data: Array.from({ length: FULL_HISTORY }, (_, index) => ({
      ...tenant,
      runId: run.id,
      testIdentityId: identities.full,
      status: 'pass' as const,
      durationMs: 700,
      startedAt: new Date(run.startedAt.getTime() + index * MINUTE_MS),
    })),
  })

  return { identities, onceExecutionId: once.id }
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  if (!process.env.DATABASE_URL) {
    throw new Error('Set DATABASE_URL to the database the dashboard reads.')
  }
  const baseURL = config.projects[0]?.use.baseURL
  if (!baseURL) throw new Error('The Playwright config has no baseURL.')

  const prisma = createPrismaClient()
  try {
    const project = await findDemoProject(prisma)
    mkdirSync(AUTH_DIR, { recursive: true })
    const { hostname } = new URL(baseURL)
    await signIn(prisma, project.orgId, OWNER, hostname)
    await signIn(prisma, project.orgId, MEMBER, hostname)

    const projectPath = `/projects/${project.id}`
    const tests = {} as Seeded['tests']
    for (const [role, title] of Object.entries(SEEDED_TITLES) as [SeededRole, string][]) {
      const id = await findDemoTest(prisma, project.id, title)
      tests[role] = { title, path: `${projectPath}/tests/${id}` }
    }

    const traced = await giveTheRegressionATrace(prisma, project.id)
    const { identities, onceExecutionId } = await addTestsWithOneAndAFullHistory(prisma, {
      orgId: project.orgId,
      projectId: project.id,
    })
    const added = {} as Seeded['added']
    for (const role of Object.keys(ADDED_TESTS) as AddedRole[]) {
      added[role] = {
        title: ADDED_TESTS[role].title,
        path: `${projectPath}/tests/${identities[role]}`,
      }
    }
    const seeded: Seeded = {
      project: projectPath,
      tests,
      added,
      trace: {
        executionId: traced.id,
        path: `${projectPath}/tests/${traced.testIdentityId}/executions/${traced.id}`,
        testMs: traced.durationMs,
      },
      browserTrace: { path: `${added.once.path}/executions/${onceExecutionId}` },
    }
    writeFileSync(SEEDED_FILE, JSON.stringify(seeded, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}
