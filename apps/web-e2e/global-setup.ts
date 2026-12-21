import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'

import {
  countStatuses,
  createPrismaClient,
  type Prisma,
  type PrismaClient,
  runCountFields,
} from '@flakemetry/db'
import type { FullConfig } from '@playwright/test'

import { addProjectWithHardNames, type HardProject } from './support/hard-names'
import { SCREENSHOT, startObjectStore } from './support/object-store'
import {
  LARGE_CI_RUN,
  LARGE_RUN,
  MASS,
  OUTAGE,
  RESCUED,
  type RunKind,
  RUNS_ORG,
  RUNS_PROJECT,
  type SeededRun,
} from './support/runs'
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
  VIEWER,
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

const BADGE_TOKEN = 'bdg_only-for-the-browser-tests'

const turnBadgesOn = async (prisma: PrismaClient, projectId: string): Promise<void> => {
  await prisma.project.update({ where: { id: projectId }, data: { badgeToken: BADGE_TOKEN } })
}

const giveTheRegressionATraceAndAScreenshot = async (
  prisma: PrismaClient,
  { orgId, projectId }: { orgId: string; projectId: string },
) => {
  const report = await prisma.rcaReport.findFirst({
    where: { projectId, executionId: { not: null } },
    select: {
      execution: {
        select: {
          id: true,
          runId: true,
          startedAt: true,
          testIdentityId: true,
          durationMs: true,
        },
      },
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
      artifactsRef: [
        {
          name: SCREENSHOT.name,
          contentType: SCREENSHOT.contentType,
          path: `test-results/${SCREENSHOT.name}`,
          key: `org/${orgId}/proj/${projectId}/run/e2e/0/${SCREENSHOT.name}`,
          sizeBytes: SCREENSHOT.body.byteLength,
        },
      ],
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

type Outcome = { test: number; status: 'pass' | 'fail' | 'flaky' | 'skip'; attempt?: number }

const addRunsOfEveryKind = async (
  prisma: PrismaClient,
): Promise<{ projectPath: string; runs: Record<RunKind, SeededRun>; hard: HardProject }> => {
  const org = await prisma.org.upsert({
    where: { slug: RUNS_ORG.slug },
    create: RUNS_ORG,
    update: {},
  })
  await prisma.project.deleteMany({ where: { orgId: org.id } })
  const project = await prisma.project.create({
    data: { orgId: org.id, ...RUNS_PROJECT, public: true },
  })
  const tenant = { orgId: org.id, projectId: project.id }
  const projectPath = `/projects/${project.id}`

  const startedAt = new Date(Date.now() - DAY_MS)
  const titleOf = (test: number): string =>
    test < RESCUED.flaky.length
      ? (RESCUED.flaky[test] as string)
      : test === RESCUED.flaky.length
        ? RESCUED.skipped
        : `keeps task ${String(test).padStart(4, '0')} in the list`
  await prisma.testIdentity.createMany({
    data: Array.from({ length: LARGE_RUN.tests }, (_, test) => ({
      ...tenant,
      fingerprint: `e2e-runs:${test}`,
      filePath: `e2e/tasks/${String(Math.floor(test / 50)).padStart(3, '0')}.spec.ts`,
      suite: 'tasks',
      title: titleOf(test),
      firstSeenAt: startedAt,
      lastSeenAt: startedAt,
    })),
  })
  const identities = await prisma.testIdentity.findMany({
    where: { projectId: project.id },
    select: { id: true, fingerprint: true },
  })
  const identityOf = new Map(
    identities.map((identity) => [Number(identity.fingerprint.split(':')[1]), identity.id]),
  )

  let hour = 0
  const addRun = async (
    sha: string,
    tests: number,
    outcomes: Outcome[],
    run: Partial<Prisma.RunUncheckedCreateInput> & { errorOf?: (test: number) => string },
  ): Promise<SeededRun> => {
    hour += 1
    const at = new Date(startedAt.getTime() + hour * 60 * MINUTE_MS)
    const named = new Set(outcomes.map((outcome) => outcome.test))
    const executions: Outcome[] = [
      ...outcomes,
      ...Array.from({ length: tests }, (_, test) => test)
        .filter((test) => !named.has(test))
        .map((test) => ({ test, status: 'pass' as const })),
    ]
    const { errorOf, ...fields } = run
    const created = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: `e2e-runs-${hour}`,
        commitSha: sha,
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'failed',
        startedAt: at,
        durationMs: 5 * MINUTE_MS,
        ...runCountFields(countStatuses(executions.map((execution) => execution.status))),
        storedExecutions: executions.length,
        ...fields,
      },
    })
    await prisma.testExecution.createMany({
      data: executions.map((execution, ordinal) => ({
        ...tenant,
        runId: created.id,
        testIdentityId: identityOf.get(execution.test) as string,
        ordinal,
        attempt: execution.attempt ?? 1,
        status: execution.status,
        durationMs: execution.status === 'skip' ? 0 : 900,
        errorMessage: execution.status === 'fail' ? (errorOf?.(execution.test) ?? null) : null,
        startedAt: fields.durationMs === null ? at : new Date(at.getTime() + ordinal * 1000),
      })),
    })
    return { path: `${projectPath}/runs/${created.id}`, sha }
  }

  const rescued = await addRun(
    'a890c8b0000000000000000000000000000000a1',
    RESCUED.passed + RESCUED.flaky.length + 1,
    [
      ...RESCUED.flaky.flatMap((_, test) => [
        { test, status: 'fail' as const, attempt: 1 },
        { test, status: 'fail' as const, attempt: 2 },
        { test, status: 'flaky' as const, attempt: 3 },
      ]),
      { test: RESCUED.flaky.length, status: 'skip' },
    ],
    { status: 'passed', errorOf: () => RESCUED.error },
  )
  const mass = await addRun(
    'deadbee0000000000000000000000000000000b2',
    MASS.tests,
    Array.from({ length: MASS.failing }, (_, test) => ({ test, status: 'fail' as const })),
    { durationMs: null, errorOf: () => MASS.error },
  )
  const outage = await addRun(
    'c0ffee10000000000000000000000000000000c3',
    OUTAGE.tests,
    [
      ...Array.from({ length: OUTAGE.shared }, (_, test) => ({ test, status: 'fail' as const })),
      { test: OUTAGE.tests - 1, status: 'fail' },
    ],
    {
      errorOf: (test) => (test < OUTAGE.shared ? OUTAGE.sharedError : OUTAGE.ownError),
    },
  )
  await addRun('c0ffee10000000000000000000000000000000c3', OUTAGE.tests, [], {
    status: 'passed',
  })
  const empty = await addRun('e0e0e0e0000000000000000000000000000000d4', 0, [], {
    durationMs: null,
  })
  const large = await addRun(
    'b16b16b0000000000000000000000000000000e5',
    LARGE_RUN.tests,
    Array.from({ length: LARGE_RUN.failing }, (_, index) => ({
      test: LARGE_RUN.tests - 1 - index,
      status: 'fail' as const,
    })),
    {
      ciRunId: LARGE_CI_RUN,
      shardIndex: 2,
      shardTotal: 4,
      errorOf: (test) => `expected the list to hold task ${test}`,
    },
  )

  const hard = await addProjectWithHardNames(prisma, org.id)

  return { projectPath, runs: { rescued, mass, outage, empty, large }, hard }
}

export default async function globalSetup(config: FullConfig): Promise<() => Promise<void>> {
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
    await signIn(prisma, project.orgId, VIEWER, hostname)

    const projectPath = `/projects/${project.id}`
    const tests = {} as Seeded['tests']
    for (const [role, title] of Object.entries(SEEDED_TITLES) as [SeededRole, string][]) {
      const id = await findDemoTest(prisma, project.id, title)
      tests[role] = { title, path: `${projectPath}/tests/${id}` }
    }

    await turnBadgesOn(prisma, project.id)
    const traced = await giveTheRegressionATraceAndAScreenshot(prisma, {
      orgId: project.orgId,
      projectId: project.id,
    })
    const runKinds = await addRunsOfEveryKind(prisma)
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
        runPath: `${projectPath}/runs/${traced.runId}`,
      },
      browserTrace: { path: `${added.once.path}/executions/${onceExecutionId}` },
      runsProject: runKinds.projectPath,
      runs: runKinds.runs,
      hard: runKinds.hard,
    }
    writeFileSync(SEEDED_FILE, JSON.stringify(seeded, null, 2))
  } finally {
    await prisma.$disconnect()
  }
  return startObjectStore()
}
