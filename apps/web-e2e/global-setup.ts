import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'

import { createPrismaClient, type PrismaClient } from '@flakemetry/db'
import type { FullConfig } from '@playwright/test'

import {
  type Account,
  AUTH_DIR,
  MEMBER,
  OWNER,
  type Seeded,
  SEEDED_FILE,
  SEEDED_TITLES,
  type SeededRole,
} from './support/seeded'
import { regressionSpans, ROOT_SPAN_ID, TRACE_ID } from './support/trace'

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
    select: { execution: { select: { id: true, startedAt: true, testIdentityId: true } } },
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
    const seeded: Seeded = {
      project: projectPath,
      tests,
      trace: {
        executionId: traced.id,
        path: `${projectPath}/tests/${traced.testIdentityId}/executions/${traced.id}`,
      },
    }
    writeFileSync(SEEDED_FILE, JSON.stringify(seeded, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}
