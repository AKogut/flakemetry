import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  acceptedRunBatchSchema,
  CONTRACT_VERSION,
  flakyScoreSchema,
  ingestRunBatchSchema,
  runSchema,
  runsListInputSchema,
  runSummaryInputSchema,
  semverSchema,
  testExecutionSchema,
  testIdentitySchema,
} from '../index'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const validRun = {
  id: uuid(1),
  projectId: uuid(2),
  commitSha: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0',
  branch: 'main',
  prNumber: 42,
  ciProvider: 'github_actions',
  ciRunId: '1234567890',
  trigger: 'pull_request',
  status: 'failed',
  startedAt: new Date('2026-07-15T10:00:00Z'),
  finishedAt: new Date('2026-07-15T10:05:00Z'),
  durationMs: 300000,
  gitDiffStat: { filesChanged: 3 },
  otelTraceId: '4bf92f3577b34da6a3ce929d0e0e4736',
}

const validBatch = {
  contractVersion: CONTRACT_VERSION,
  idempotencyKey: 'gh-1234567890-attempt-1',
  resource: {
    ciProvider: 'github_actions',
    ciRunId: '1234567890',
    commitSha: 'a1b2c3d',
    branch: 'feat/login',
    prNumber: 7,
    trigger: 'pull_request',
  },
  run: {
    status: 'failed',
    startedAt: '2026-07-15T10:00:00Z',
    finishedAt: '2026-07-15T10:05:00Z',
  },
  executions: [
    {
      filePath: 'auth/login.spec.ts',
      suite: 'auth',
      title: 'logs in with valid creds',
      status: 'fail',
      attempt: 1,
      startedAt: '2026-07-15T10:01:00Z',
      durationMs: 1834,
      error: {
        type: 'TimeoutError',
        message: 'locator.click: Timeout 30000ms exceeded',
        stack: 'TimeoutError: locator.click: Timeout 30000ms exceeded\n    at login.spec.ts:12:5',
      },
    },
    {
      filePath: 'auth/login.spec.ts',
      suite: 'auth',
      title: 'logs in with valid creds',
      status: 'pass',
      attempt: 2,
      retryOfIndex: 0,
      startedAt: '2026-07-15T10:01:35Z',
      durationMs: 1420,
    },
  ],
}

describe('contract version', () => {
  it('is valid semver', () => {
    expect(semverSchema.safeParse(CONTRACT_VERSION).success).toBe(true)
  })
})

describe('run schema', () => {
  it('parses a valid run', () => {
    expect(runSchema.parse(validRun).id).toBe(validRun.id)
  })

  it('survives a JSON round-trip with date coercion', () => {
    const wire = JSON.parse(JSON.stringify(validRun))
    const parsed = runSchema.parse(wire)
    expect(parsed.startedAt.getTime()).toBe(validRun.startedAt.getTime())
    expect(parsed.finishedAt?.getTime()).toBe(validRun.finishedAt.getTime())
  })

  it('rejects a malformed commit sha', () => {
    expect(runSchema.safeParse({ ...validRun, commitSha: 'not-a-sha!' }).success).toBe(false)
  })

  it('rejects an unknown status', () => {
    expect(runSchema.safeParse({ ...validRun, status: 'exploded' }).success).toBe(false)
  })
})

describe('ingestion batch schema', () => {
  it('parses a valid batch and defaults attempt', () => {
    const parsed = ingestRunBatchSchema.parse(validBatch)
    expect(parsed.executions).toHaveLength(2)
    expect(parsed.executions[1]?.retryOfIndex).toBe(0)
    expect(parsed.run.startedAt).toBeInstanceOf(Date)
  })

  it('rejects a short idempotency key', () => {
    expect(ingestRunBatchSchema.safeParse({ ...validBatch, idempotencyKey: 'x' }).success).toBe(
      false,
    )
  })

  it('rejects negative durations', () => {
    const bad = {
      ...validBatch,
      executions: [{ ...validBatch.executions[0], durationMs: -5 }],
    }
    expect(ingestRunBatchSchema.safeParse(bad).success).toBe(false)
  })
})

describe('the dates of a batch', () => {
  const NOW = Date.parse('2026-07-16T12:00:00.000Z')
  const DAY = 24 * 60 * 60 * 1000
  const FIRST = Date.parse('2000-01-01T00:00:00.000Z')

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const batchWith = ({
    run = {},
    test = {},
  }: {
    run?: Partial<Record<'startedAt' | 'finishedAt', unknown>>
    test?: { startedAt?: unknown }
  }) => ({
    ...validBatch,
    run: { ...validBatch.run, finishedAt: undefined, ...run },
    executions: [{ ...validBatch.executions[0], ...test }],
  })

  const issuesOf = (batch: object) =>
    ingestRunBatchSchema
      .safeParse(batch)
      .error?.issues.map(({ path, message }) => [path.join('.'), message])

  it.each([
    ['the first moment of 2000', FIRST],
    ['a clock that is a day ahead', NOW + DAY],
  ])('can be %s', (_, time) => {
    const startedAt = new Date(time)
    expect(issuesOf(batchWith({ run: { startedAt }, test: { startedAt } }))).toBeUndefined()
  })

  it.each([
    ['the year 1, the default of .NET', '0001-01-01T00:00:00.000Z'],
    ['1970', 0],
    ['the last moment of 1999', FIRST - 1],
    ['more than a day ahead', NOW + DAY + 1],
    ['2090', '2090-01-01T00:00:00.000Z'],
    ['the last one there is', 8.64e15],
  ])('cannot be %s, and the field is named with what to check', (_, time) => {
    const startedAt = new Date(time)
    const reason = expect.stringMatching(/2000 or later.*one day ahead of now.*Check the clock/)

    expect(issuesOf(batchWith({ run: { startedAt } }))).toEqual([['run.startedAt', reason]])
    expect(issuesOf(batchWith({ test: { startedAt } }))).toEqual([
      ['executions.0.startedAt', reason],
    ])
  })

  it('let a run end as late as its duration allows, but not before 2000', () => {
    const startedAt = new Date(NOW)

    expect(
      issuesOf(batchWith({ run: { startedAt, finishedAt: new Date(NOW + 3 * DAY) } })),
    ).toBeUndefined()
    expect(issuesOf(batchWith({ run: { startedAt, finishedAt: new Date(0) } }))).toEqual([
      ['run.finishedAt', expect.stringContaining('2000 or later')],
    ])
  })

  it('do not lose a run that was accepted before, whatever the clock of the reader says', () => {
    const accepted = batchWith({
      run: { startedAt: new Date(0), finishedAt: new Date(5000) },
      test: { startedAt: new Date(NOW + 2 * DAY) },
    })

    expect(acceptedRunBatchSchema.safeParse(accepted).error).toBeUndefined()
  })
})

describe('a value of parameters and attributes', () => {
  const nested = (levels: number): object => {
    let value: object = {}
    for (let level = levels - 1; level > 0; level -= 1) value = level % 2 ? { value } : [value]
    return value
  }
  const batchWith = (execution: object) => ({
    ...validBatch,
    executions: [{ ...validBatch.executions[0], ...execution }],
  })
  const step = (attributes: object) => ({
    spans: [{ spanId: '1', name: 'click', startedAt: new Date(), durationMs: 1, attributes }],
  })

  it('can hold 200 levels', () => {
    const attributes = nested(200)
    const batch = batchWith({ params: attributes, attributes, ...step(attributes) })
    expect(ingestRunBatchSchema.safeParse(batch).error).toBeUndefined()
  })

  it.each([201, 100_000])('is refused with %i levels, by the path of the field', (levels) => {
    const value = nested(levels)
    const batch = batchWith({ params: value, attributes: value, ...step(value) })
    const message = 'a value can hold at most 200 levels of objects and arrays'

    expect(ingestRunBatchSchema.safeParse(batch).error?.issues).toMatchObject([
      { path: ['executions', 0, 'params'], message },
      { path: ['executions', 0, 'attributes'], message },
      { path: ['executions', 0, 'spans', 0, 'attributes'], message },
    ])
  })
})

describe('flaky score schema', () => {
  it('rejects a score above 1', () => {
    const base = {
      testIdentityId: uuid(3),
      projectId: uuid(2),
      score: 1.2,
      flipRate: 0.4,
      passOnRerunRate: 0.8,
      sameShaVariance: 0.5,
      entropy: 0.9,
      failIsolation: 0.7,
      reasonCodes: [{ code: 'PASS_ON_RERUN', message: 'passed on rerun 4/5 times' }],
      quarantineCandidate: true,
      lastFlakedAt: new Date(),
      modelVersion: '0.1.0',
      updatedAt: new Date(),
    }
    expect(flakyScoreSchema.safeParse(base).success).toBe(false)
    expect(flakyScoreSchema.safeParse({ ...base, score: 0.86 }).success).toBe(true)
  })
})

describe('execution schema', () => {
  it('links retries through retryOf and enforces attempt bounds', () => {
    const execution = {
      id: uuid(10),
      projectId: uuid(2),
      runId: uuid(1),
      testIdentityId: uuid(3),
      attempt: 2,
      retryOf: uuid(9),
      status: 'flaky',
      durationMs: 1500,
      errorMessage: null,
      errorSignatureId: null,
      otelTraceId: null,
      otelSpanId: null,
      artifactsRef: null,
      attributes: null,
      startedAt: new Date(),
    }
    expect(testExecutionSchema.parse(execution).attempt).toBe(2)
    expect(testExecutionSchema.safeParse({ ...execution, attempt: 0 }).success).toBe(false)
  })
})

describe('test identity schema', () => {
  it('carries aliases for stitched history', () => {
    const identity = {
      id: uuid(3),
      projectId: uuid(2),
      fingerprint: 'sha256:abc',
      filePath: 'auth/login.spec.ts',
      suite: 'auth',
      title: 'logs in with valid creds',
      paramsHash: null,
      aliases: ['sha256:old'],
      quarantined: false,
      quarantineReason: null,
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
    }
    expect(testIdentitySchema.parse(identity).aliases).toContain('sha256:old')
  })
})

describe('a commit', () => {
  it('is read in lower case, whichever case it is written in', () => {
    const commitSha = 'A1B2C3D'
    const batch = { ...validBatch, resource: { ...validBatch.resource, commitSha } }

    expect(ingestRunBatchSchema.parse(batch).resource.commitSha).toBe('a1b2c3d')
    expect(runSummaryInputSchema.parse({ commitSha }).commitSha).toBe('a1b2c3d')
    expect(runSummaryInputSchema.safeParse({ commitSha: 'A1B2C3G' }).success).toBe(false)
  })
})

describe('the dates of a list of runs', () => {
  it.each(['-000001-01-01T00:00:00Z', '0000-12-31T23:59:59Z', '+010000-01-01T00:00:00Z'])(
    'cannot be %s, which the database cannot hold',
    (date) => {
      for (const bound of ['since', 'until']) {
        const { error } = runsListInputSchema.safeParse({ [bound]: date })
        expect(error?.issues).toMatchObject([
          { path: [bound], message: 'a date has to be between the years 1 and 9999' },
        ])
      }
    },
  )

  it('can be any other', () => {
    expect(runsListInputSchema.safeParse({ since: '0001-01-01T00:00:00Z' }).success).toBe(true)
  })
})
