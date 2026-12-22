import type { PrGate } from '@flakemetry/contracts'
import { createPrismaClient, type Prisma } from '@flakemetry/db'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { getPrGate, renderGateComment } from '../gate'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const NOW = new Date('2026-07-16T12:00:00Z')
const PR_COMMIT = 'deadbee'

interface Seed {
  projectId: string
  newlyBrokenId: string
  knownFlakeId: string
}

const seed = async (): Promise<Seed> => {
  const org = await prisma.org.create({ data: { name: 'Acme', slug: `acme-${Date.now()}` } })
  const project = await prisma.project.create({
    data: { orgId: org.id, name: 'Web', slug: 'web' },
  })
  const tenant = { orgId: org.id, projectId: project.id }

  const newlyBroken = await prisma.testIdentity.create({
    data: {
      ...tenant,
      fingerprint: 'fp-new',
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'logs in',
    },
  })
  const knownFlake = await prisma.testIdentity.create({
    data: {
      ...tenant,
      fingerprint: 'fp-known',
      filePath: 'e2e/cart.spec.ts',
      suite: 'shop',
      title: 'adds to cart',
    },
  })

  const baseRun = await prisma.run.create({
    data: {
      ...tenant,
      idempotencyKey: 'base-1',
      commitSha: 'base123',
      branch: 'main',
      ciProvider: 'github_actions',
      trigger: 'push',
      status: 'passed',
      startedAt: new Date('2026-07-15T10:00:00Z'),
    },
  })
  await prisma.testExecution.createMany({
    data: [
      {
        ...tenant,
        runId: baseRun.id,
        ordinal: 0,
        testIdentityId: newlyBroken.id,
        attempt: 1,
        status: 'pass',
        durationMs: 900,
        startedAt: new Date('2026-07-15T10:00:01Z'),
      },
      {
        ...tenant,
        runId: baseRun.id,
        ordinal: 1,
        testIdentityId: knownFlake.id,
        attempt: 1,
        status: 'flaky',
        durationMs: 1200,
        startedAt: new Date('2026-07-15T10:00:02Z'),
      },
    ],
  })

  const prRun = await prisma.run.create({
    data: {
      ...tenant,
      idempotencyKey: 'pr-1',
      commitSha: PR_COMMIT,
      branch: 'feature/x',
      prNumber: 7,
      ciProvider: 'github_actions',
      trigger: 'pull_request',
      status: 'failed',
      startedAt: new Date('2026-07-16T10:00:00Z'),
    },
  })
  await prisma.testExecution.createMany({
    data: [
      {
        ...tenant,
        runId: prRun.id,
        ordinal: 0,
        testIdentityId: newlyBroken.id,
        attempt: 1,
        status: 'fail',
        durationMs: 1800,
        errorMessage: 'Timeout',
        startedAt: new Date('2026-07-16T10:00:01Z'),
      },
      {
        ...tenant,
        runId: prRun.id,
        ordinal: 1,
        testIdentityId: knownFlake.id,
        attempt: 1,
        status: 'fail',
        durationMs: 1400,
        errorMessage: 'Assertion',
        startedAt: new Date('2026-07-16T10:00:02Z'),
      },
    ] as Prisma.TestExecutionCreateManyInput[],
  })

  return { projectId: project.id, newlyBrokenId: newlyBroken.id, knownFlakeId: knownFlake.id }
}

const baseGate = (overrides: Partial<PrGate> = {}): PrGate => ({
  commitSha: 'deadbeefcafe',
  branch: 'feature/login',
  baseBranch: 'main',
  prNumber: 7,
  runStatus: 'failed',
  newFailures: 1,
  knownFlakes: 1,
  strictness: 'new',
  verdict: 'block',
  progress: {
    complete: true,
    waiting: false,
    queuedBatches: 0,
    failedBatches: 0,
    missingShards: [],
    reason: null,
  },
  tests: [
    {
      testIdentityId: 't1',
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'logs in',
      variant: null,
      params: null,
      status: 'fail',
      errorMessage: null,
      firstErrorMessage: null,
      topReason: null,
      knownIssueRef: null,
      score: 0,
      quarantined: false,
      classification: 'new_failure',
      baseFailRate: 0,
      baseSampleSize: 0,
    },
    {
      testIdentityId: 't2',
      filePath: 'e2e/cart.spec.ts',
      suite: 'shop',
      title: 'adds to cart',
      variant: null,
      params: null,
      status: 'flaky',
      errorMessage: null,
      firstErrorMessage: null,
      topReason: null,
      knownIssueRef: null,
      score: 0.7,
      quarantined: false,
      classification: 'known_flake',
      baseFailRate: 0.2,
      baseSampleSize: 10,
    },
  ],
  ...overrides,
})

describe('renderGateComment', () => {
  it('renders verdict, marker and a per-test table', () => {
    const md = renderGateComment(baseGate())
    expect(md).toContain('<!-- flakemetry:pr-gate -->')
    expect(md).toContain('🚫 **Blocked** — 1 new failure(s)')
    expect(md).toContain('| Test | In this run | Verdict | On base |')
    expect(md).toContain('🔴 new failure')
    expect(md).toContain('🟡 known flake')
    expect(md).toContain('20% of 10')
  })

  it('marks a quarantined test distinctly from a plain known flake', () => {
    const gate = baseGate()
    gate.tests[1]!.quarantined = true
    const md = renderGateComment(gate)
    expect(md).toContain('🔒 quarantined')
    expect(md).not.toContain('🟡 known flake')
  })

  it('says which parameters failed', () => {
    const gate = baseGate()
    gate.tests[0]!.params = { browser: 'firefox' }

    expect(renderGateComment(gate)).toContain(
      '| `e2e/login.spec.ts` › `logs in · browser="firefox"` | failed |',
    )
  })

  it('says why a test failed next to its verdict', () => {
    const gate = baseGate()
    Object.assign(gate.tests[0]!, {
      errorMessage: 'order 17 already exists',
      firstErrorMessage: 'answer was 503',
    })
    Object.assign(gate.tests[1]!, { firstErrorMessage: 'button | not found' })
    const md = renderGateComment(gate)

    expect(md).toContain(
      '| `e2e/login.spec.ts` › `logs in`<br>`order 17 already exists`<br>first try: `answer was 503` | failed | 🔴 new failure |',
    )
    expect(md).toContain(
      '| `e2e/cart.spec.ts` › `adds to cart`<br>`button \\| not found` | flaked | 🟡 known flake |',
    )
  })

  it('renders a clean pass when nothing failed', () => {
    const md = renderGateComment(
      baseGate({ verdict: 'pass', newFailures: 0, knownFlakes: 0, tests: [] }),
    )
    expect(md).toContain('✅ **Passed** — no failing or flaky tests')
    expect(md).not.toContain('| Test |')
  })

  it('counts what it blocks on when known flakes block too', () => {
    const md = renderGateComment(baseGate({ strictness: 'any', newFailures: 0, knownFlakes: 2 }))

    expect(md).toContain('🚫 **Blocked** — 0 new failure(s), 2 known flake(s)')
  })

  it('names the new failures when it only reports', () => {
    const md = renderGateComment(baseGate({ strictness: 'off', verdict: 'pass', newFailures: 3 }))

    expect(md).toContain('**Report only** — 3 new failure(s), 1 known flake(s)')
    expect(md).not.toContain('no new failures')
    expect(md).not.toContain('Passed')
  })

  it('fits in one comment and lists the new failures before the known flakes', () => {
    const [broken, flake] = baseGate().tests
    const flakes = Array.from({ length: 1500 }, () => ({ ...flake!, title: 'x'.repeat(60) }))
    const md = renderGateComment(baseGate({ knownFlakes: 1500, tests: [...flakes, broken!] }))
    const rows = md.split('\n').filter((line) => line.startsWith('| `'))

    expect(md.length).toBeLessThanOrEqual(65_536)
    expect(rows[0]).toContain('🔴 new failure')
    expect(md).toContain(`**${1501 - rows.length} more tests are not listed**`)
  })

  it('neutralises markdown injection from branch and test fields', () => {
    const md = renderGateComment(
      baseGate({
        branch: '`[click](http://evil)`',
        baseBranch: 'main`\n# pwned',
        tests: [
          {
            testIdentityId: 't1',
            filePath: 'a`.ts',
            suite: 's',
            title: 'boom` | ` <img src=x>',
            variant: null,
            params: null,
            status: 'fail',
            errorMessage: null,
            firstErrorMessage: null,
            topReason: null,
            knownIssueRef: null,
            score: 0,
            quarantined: false,
            classification: 'new_failure',
            baseFailRate: 0,
            baseSampleSize: 0,
          },
        ],
      }),
    )
    expect(md).not.toMatch(/``/)
    expect(md).not.toMatch(/^#\s*pwned/m)
    const summaryLine = md.split('\n').find((line) => line.includes('click'))
    expect(summaryLine).toMatch(/`\[click\]\(http:\/\/evil\)`/)
    const tableRow = md.split('\n').find((line) => line.includes('boom'))
    expect(tableRow).toBeDefined()
    expect(tableRow).not.toMatch(/``/)
    expect(tableRow).toContain('boom \\|')
  })

  it('keeps a backslash in a test title from opening a cell', () => {
    const gate = baseGate()
    gate.tests[0]!.title = 'splits on a\\|b'
    gate.tests[0]!.filePath = 'tests\\login.spec.ts'
    const row = renderGateComment(gate)
      .split('\n')
      .find((line) => line.includes('splits on'))
    expect(row).toContain('splits on a\\\\\\|b')
    expect(row).toContain('`tests/login.spec.ts`')
  })

  it('shows the name of a test as it is written', () => {
    const gate = baseGate()
    gate.tests[0]!.title = '@smoke [Open](https://example.com) <b>x</b> \\d+'

    expect(renderGateComment(gate)).toContain(
      ' › `@smoke [Open](https://example.com) <b>x</b> \\d+` |',
    )
  })
})

describe.skipIf(!hasDb)('getPrGate', () => {
  beforeEach(async () => {
    await prisma.flakyScore.deleteMany()
    await prisma.testExecution.deleteMany()
    await prisma.testIdentity.deleteMany()
    await prisma.run.deleteMany()
    await prisma.project.deleteMany()
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('blocks a genuinely new failure but not a test that already flakes on base', async () => {
    const s = await seed()
    const gate = await getPrGate(prisma, s.projectId, PR_COMMIT, { baseBranch: 'main', now: NOW })

    expect(gate).not.toBeNull()
    expect(gate?.verdict).toBe('block')
    expect(gate?.newFailures).toBe(1)
    expect(gate?.knownFlakes).toBe(1)

    const byId = new Map(gate?.tests.map((test) => [test.testIdentityId, test]))
    expect(byId.get(s.newlyBrokenId)?.classification).toBe('new_failure')
    expect(byId.get(s.knownFlakeId)?.classification).toBe('known_flake')
    expect(byId.get(s.knownFlakeId)?.baseSampleSize).toBe(1)
  })

  it('treats a quarantined test as a known flake even with a clean base', async () => {
    const s = await seed()
    await prisma.testExecution.deleteMany({
      where: { testIdentityId: s.knownFlakeId, run: { branch: 'main' } },
    })
    await prisma.testIdentity.update({
      where: { id: s.knownFlakeId },
      data: { quarantined: true },
    })

    const gate = await getPrGate(prisma, s.projectId, PR_COMMIT, { baseBranch: 'main', now: NOW })
    const known = gate?.tests.find((test) => test.testIdentityId === s.knownFlakeId)
    expect(known?.classification).toBe('known_flake')
  })

  it('never blocks when strictness is off, and blocks any failure when strictness is any', async () => {
    const s = await seed()
    const off = await getPrGate(prisma, s.projectId, PR_COMMIT, {
      baseBranch: 'main',
      strictness: 'off',
      now: NOW,
    })
    expect(off?.verdict).toBe('pass')

    const any = await getPrGate(prisma, s.projectId, PR_COMMIT, {
      baseBranch: 'main',
      strictness: 'any',
      now: NOW,
    })
    expect(any?.verdict).toBe('block')
  })

  it('returns null when no run matches the commit', async () => {
    const s = await seed()
    const gate = await getPrGate(prisma, s.projectId, 'ffffff', { baseBranch: 'main', now: NOW })
    expect(gate).toBeNull()
  })
})

const waitingFor = (reason: string): PrGate['progress'] => ({
  complete: false,
  waiting: true,
  queuedBatches: 1,
  failedBatches: 0,
  missingShards: [],
  reason,
})

describe('renderGateComment of an incomplete commit', () => {
  it('does not say that the gate passed', () => {
    const comment = renderGateComment(
      baseGate({
        verdict: 'pass',
        newFailures: 0,
        knownFlakes: 0,
        tests: [],
        progress: waitingFor('1 batch is still in the queue'),
      }),
    )

    expect(comment).not.toContain('Passed')
    expect(comment).toContain('**No verdict yet** — no failing or flaky tests so far')
    expect(comment).toContain('⏳ **Incomplete:** 1 batch is still in the queue.')
  })

  it('still says that it is blocked, and that more may come', () => {
    const comment = renderGateComment(
      baseGate({ progress: waitingFor('shard 2 of 2 has not arrived') }),
    )

    expect(comment).toContain('**Blocked**')
    expect(comment).toContain('⏳ **Incomplete:** shard 2 of 2 has not arrived.')
  })

  it('keeps the name of a variant from writing markup', () => {
    const comment = renderGateComment(
      baseGate({
        progress: waitingFor('shard 2 of 2 (<img src=x>\n# big *loud*) has not arrived'),
      }),
    )

    expect(comment).toContain('(\\<img src=x\\> # big \\*loud\\*)')
  })
})
