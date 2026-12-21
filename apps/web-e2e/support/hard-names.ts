import type { PrismaClient } from '@flakemetry/db'

const DAY_MS = 24 * 60 * 60 * 1000
const MORE_THAN_A_YEAR = 366 * DAY_MS

const unbroken = (word: string, length: number): string =>
  word.repeat(Math.ceil(length / word.length)).slice(0, length)

export const HARD_NAMES = {
  project: unbroken('ProjectWithoutASpace', 60),
  branch: unbroken('branch_without_a_break_', 255),
  title: unbroken('TitleWithoutASpace', 400),
  variant: unbroken('variant_without_a_break_', 200),
}

export const TWINS = { title: 'pays with a saved card', labels: ['firefox', 'webkit'] }

export const PARAMETRIZED = { title: 'test_login', labels: ['role="admin"', 'role="guest"'] }

export const DATABASE_ERROR = 'index row size 5032 exceeds btree version 4 maximum 2704'

export interface HardProject {
  path: string
  recentRun: string
  oldRun: string
  oldYear: number
  twinTest: string
  longTest: string
}

const TESTS = [
  ...TWINS.labels.map((variant) => ({
    title: TWINS.title,
    suite: 'Checkout',
    filePath: 'e2e/checkout.spec.ts',
    params: { variant },
  })),
  ...['admin', 'guest'].map((role) => ({
    title: PARAMETRIZED.title,
    suite: 'tests.test_login',
    filePath: 'tests/test_login.py',
    params: { role },
  })),
  {
    title: HARD_NAMES.title,
    suite: unbroken('SuiteWithoutASpace', 300),
    filePath: `e2e/${unbroken('folder_without_a_break', 300)}.spec.ts`,
    params: { variant: HARD_NAMES.variant },
  },
]

export const addProjectWithHardNames = async (
  prisma: PrismaClient,
  orgId: string,
): Promise<HardProject> => {
  const project = await prisma.project.create({
    data: {
      orgId,
      name: HARD_NAMES.project,
      slug: 'hard-names',
      public: true,
      codeowners: `* ${['team', 'crew', 'squad'].map((word) => `@acme/${unbroken(word, 60)}`).join(' ')}\n`,
    },
  })
  const tenant = { orgId, projectId: project.id }
  const now = Date.now()
  const recent = new Date(now - DAY_MS)
  const old = new Date(now - MORE_THAN_A_YEAR)

  const identities = await prisma.testIdentity.createManyAndReturn({
    data: TESTS.map((test, index) => ({
      ...tenant,
      ...test,
      paramsHash: `hard-names-${index}`,
      fingerprint: `hard-names:${index}`,
      firstSeenAt: old,
      lastSeenAt: recent,
    })),
    select: { id: true, fingerprint: true },
  })
  const idOf = (index: number): string =>
    identities.find((identity) => identity.fingerprint === `hard-names:${index}`)?.id as string
  const testIds = TESTS.map((_, index) => idOf(index))

  const cluster = await prisma.errorCluster.create({ data: { ...tenant, label: 'one cause' } })
  const signature = await prisma.errorSignature.create({
    data: {
      ...tenant,
      normalizedHash: 'hard-names',
      sampleMessage: 'expected 200, received 500',
      stackTemplate: '',
      clusterId: cluster.id,
      occurrenceCount: TESTS.length,
    },
  })

  const run = {
    ...tenant,
    ciProvider: 'github_actions' as const,
    trigger: 'push' as const,
    durationMs: 60_000,
    storedExecutions: TESTS.length,
  }
  const recentRun = await prisma.run.create({
    data: {
      ...run,
      idempotencyKey: 'hard-names-recent',
      commitSha: '1a2b3c40000000000000000000000000000000f6',
      branch: HARD_NAMES.branch,
      variant: HARD_NAMES.variant,
      status: 'failed',
      startedAt: recent,
      passedCount: 123_456,
      failedCount: 12_345,
      flakyCount: 2_345,
      skippedCount: 34_567,
    },
  })
  const oldRun = await prisma.run.create({
    data: {
      ...run,
      idempotencyKey: 'hard-names-old',
      commitSha: '5d6e7f80000000000000000000000000000000a7',
      branch: 'main',
      status: 'passed',
      startedAt: old,
      passedCount: TESTS.length,
    },
  })
  await prisma.testExecution.createMany({
    data: testIds.flatMap((testIdentityId, ordinal) => [
      {
        ...tenant,
        runId: oldRun.id,
        testIdentityId,
        ordinal,
        status: 'pass' as const,
        durationMs: 900,
        startedAt: old,
      },
      {
        ...tenant,
        runId: recentRun.id,
        testIdentityId,
        ordinal,
        status: 'fail' as const,
        durationMs: 900,
        startedAt: recent,
        errorMessage: `expected 200, received 500 ${unbroken('payload', 300)}`,
        errorSignatureId: signature.id,
      },
    ]),
  })

  const day = new Date(recent.toISOString().slice(0, 10))
  const stats = { total: 2, passed: 1, failed: 1, flaky: 1, avgDurationMs: 900, rerunCount: 1 }
  await prisma.dailyTestStats.createMany({
    data: testIds.map((testIdentityId) => ({
      ...tenant,
      ...stats,
      testIdentityId,
      day,
      durationSamples: 2,
      durationMs: 1800,
      firstAttemptRuns: 2,
      firstAttemptFailedRuns: 1,
      rerunMs: 20_000,
    })),
  })
  await prisma.suiteDaily.createMany({
    data: [...new Set(TESTS.map((test) => test.suite))].map((suite) => ({
      ...tenant,
      ...stats,
      suite,
      day,
      durationSamples: 2,
      durationMs: 1800,
      rerunMs: 20_000,
    })),
  })
  await prisma.flakyScore.createMany({
    data: testIds.map((testIdentityId) => ({
      ...tenant,
      testIdentityId,
      score: 0.5,
      flipRate: 0.5,
      passOnRerunRate: 1,
      sameShaVariance: 0,
      entropy: 1,
      failIsolation: 0,
      reasonCodes: [],
      lastFlakedAt: recent,
      modelVersion: 'browser-tests',
    })),
  })

  await prisma.ingestionJob.create({
    data: {
      ...tenant,
      idempotencyKey: 'hard-names-job',
      status: 'dead',
      attempts: 5,
      lastError: DATABASE_ERROR,
    },
  })
  await prisma.otlpTrace.create({
    data: {
      ...tenant,
      traceId: '0123456789abcdef0123456789abcdef',
      state: 'failed',
      lastError: DATABASE_ERROR,
      settledAt: recent,
    },
  })

  const path = `/projects/${project.id}`
  return {
    path,
    recentRun: `${path}/runs/${recentRun.id}`,
    oldRun: `${path}/runs/${oldRun.id}`,
    oldYear: old.getUTCFullYear(),
    twinTest: `${path}/tests/${idOf(0)}`,
    longTest: `${path}/tests/${idOf(TESTS.length - 1)}`,
  }
}
