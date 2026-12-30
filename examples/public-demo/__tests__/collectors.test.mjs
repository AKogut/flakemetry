import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  candidatesOf,
  COLLECTORS,
  conclusionOf,
  isOwnRun,
  JOBS,
  takeFirstPerSource,
} from '../lib/collectors.mjs'

const REPOSITORY = 1241609465
const FORK = 1300000001

const artifact = (id, name, runId, overrides = {}) => ({
  id,
  name,
  expired: false,
  workflow_run: {
    id: runId,
    repository_id: REPOSITORY,
    head_repository_id: REPOSITORY,
    head_branch: 'main',
  },
  ...overrides,
})

const collect = (artifacts, known = new Set(), yields = () => true) => {
  const taken = []
  takeFirstPerSource(candidatesOf(COLLECTORS.mobile, artifacts), known, (candidate) => {
    const written = yields(candidate)
    if (written) taken.push(`${candidate.source} from ${candidate.artifact.name}`)
    return written
  })
  return taken
}

describe('the Appium collectors', () => {
  it('read the reporter batches of a night that has them, and Allure for one that does not', () => {
    const taken = collect([
      artifact(1, 'allure-results-android', 200),
      artifact(2, 'flakemetry-results-android', 200),
      artifact(3, 'allure-results-ios', 200),
      artifact(4, 'flakemetry-results-ios', 200),
      artifact(5, 'allure-results-android', 100),
      artifact(6, 'allure-results-ios', 100),
    ])

    expect(taken.sort()).toEqual([
      'r100-appium-android from allure-results-android',
      'r100-appium-ios from allure-results-ios',
      'r200-appium-android from flakemetry-results-android',
      'r200-appium-ios from flakemetry-results-ios',
    ])
  })

  it('choose for each job on its own, so one platform can switch before the other', () => {
    const taken = collect([
      artifact(1, 'allure-results-android', 200),
      artifact(2, 'allure-results-ios', 200),
      artifact(3, 'flakemetry-results-ios', 200),
    ])

    expect(taken.sort()).toEqual([
      'r200-appium-android from allure-results-android',
      'r200-appium-ios from flakemetry-results-ios',
    ])
  })

  it('fall back to Allure when the reporter artifact holds no batch', () => {
    const taken = collect(
      [artifact(1, 'allure-results-android', 200), artifact(2, 'flakemetry-results-android', 200)],
      new Set(),
      (candidate) => candidate.collector.match.source.includes('allure'),
    )

    expect(taken).toEqual(['r200-appium-android from allure-results-android'])
  })

  it('never revisit a night the history already holds, whichever artifact it came from', () => {
    const known = new Set(['r100-appium-android'])
    const taken = collect(
      [
        artifact(1, 'flakemetry-results-android', 100),
        artifact(2, 'allure-results-android', 100),
        artifact(3, 'flakemetry-results-android', 200),
      ],
      known,
    )

    expect(taken).toEqual(['r200-appium-android from flakemetry-results-android'])
    expect(known).toEqual(new Set(['r100-appium-android', 'r200-appium-android']))
  })

  it('skip artifacts that expired or came from another branch', () => {
    const taken = collect([
      artifact(1, 'flakemetry-results-android', 200, { expired: true }),
      artifact(2, 'flakemetry-results-ios', 200, {
        workflow_run: {
          id: 200,
          repository_id: REPOSITORY,
          head_repository_id: REPOSITORY,
          head_branch: 'ci/try',
        },
      }),
      artifact(3, 'allure-results-android', 200),
    ])

    expect(taken).toEqual(['r200-appium-android from allure-results-android'])
  })

  it('skip artifacts of a fork, whatever its branch is called', () => {
    const from = (run) => ({ workflow_run: { id: 300, head_branch: 'main', ...run } })
    const taken = collect([
      artifact(
        1,
        'flakemetry-results-android',
        300,
        from({ repository_id: REPOSITORY, head_repository_id: FORK }),
      ),
      artifact(2, 'flakemetry-results-ios', 300, from({ repository_id: REPOSITORY })),
      artifact(3, 'espresso-results', 300, from({})),
      artifact(4, 'allure-results-android', 200),
    ])

    expect(taken).toEqual(['r200-appium-android from allure-results-android'])
  })

  describe('reading a reporter artifact', () => {
    let directory

    afterEach(() => {
      if (directory) rmSync(directory, { recursive: true, force: true })
    })

    const meta = {
      slug: 'mobile',
      runId: 300,
      sha: 'abc1234',
      branch: 'main',
      event: 'schedule',
      startedAt: '2026-12-01T03:00:00Z',
    }

    const worker = (title, startedAt) => ({
      contractVersion: '0.1.0',
      idempotencyKey: 'github_actions-300-1-appium-android-w0-0',
      resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main' },
      run: { status: 'passed', startedAt, finishedAt: startedAt },
      executions: [
        {
          filePath: 'src/tests/auth/auth.smoke.spec.ts',
          suite: 'Authentication — Smoke',
          title,
          params: { variant: 'appium-android' },
          status: 'pass',
          attempt: 1,
          startedAt,
          durationMs: 900,
        },
      ],
    })

    it('joins the batch of every worker into one run of the job', () => {
      directory = mkdtempSync(join(tmpdir(), 'demo-collectors-'))
      mkdirSync(join(directory, 'android'))
      writeFileSync(
        join(directory, 'android', 'flakemetry-results-0-0.json'),
        JSON.stringify(worker('TC-AUTH-001 — one', '2026-12-01T03:10:00Z')),
      )
      writeFileSync(
        join(directory, 'android', 'flakemetry-results-0-1.json'),
        JSON.stringify(worker('TC-AUTH-002 — two', '2026-12-01T03:11:00Z')),
      )
      const [collector] = candidatesOf(COLLECTORS.mobile, [
        artifact(9, 'flakemetry-results-android', 300),
      ])

      const batch = collector.collector.build(
        directory,
        meta,
        collector.collector.variant(collector.match),
        collector.source,
      )

      expect(batch.idempotencyKey).toBe('demo-mobile-r300-appium-android')
      expect(batch.resource.variant).toBe('appium-android')
      expect(batch.executions.map((execution) => execution.title)).toEqual([
        'TC-AUTH-001 — one',
        'TC-AUTH-002 — two',
      ])
    })

    it('reads the batch of a spec file retried under the same worker id as later attempts', () => {
      directory = mkdtempSync(join(tmpdir(), 'demo-collectors-'))
      mkdirSync(join(directory, 'android'))
      const failed = worker('TC-AUTH-001 — one', '2026-12-01T03:10:00Z')
      failed.executions[0].status = 'fail'
      writeFileSync(
        join(directory, 'android', 'flakemetry-results-0-0.json'),
        JSON.stringify(failed),
      )
      writeFileSync(
        join(directory, 'android', 'flakemetry-results-0-0-retry1.json'),
        JSON.stringify(worker('TC-AUTH-001 — one', '2026-12-01T03:40:00Z')),
      )
      const [collector] = candidatesOf(COLLECTORS.mobile, [
        artifact(9, 'flakemetry-results-android', 300),
      ])

      const batch = collector.collector.build(directory, meta, 'appium-android', collector.source)

      expect(
        batch.executions.map(({ status, attempt, retryOfIndex }) => [
          status,
          attempt,
          retryOfIndex,
        ]),
      ).toEqual([
        ['fail', 1, undefined],
        ['flaky', 2, 0],
      ])
    })

    it('returns nothing for an artifact without batches, so Allure is read instead', () => {
      directory = mkdtempSync(join(tmpdir(), 'demo-collectors-'))
      const [collector] = candidatesOf(COLLECTORS.mobile, [
        artifact(9, 'flakemetry-results-ios', 300),
      ])

      expect(collector.collector.build(directory, meta, 'appium-ios', collector.source)).toBeNull()
    })
  })
})

describe('the runs without tests', () => {
  it('are taken from the repository itself and not from its forks', () => {
    const repository = { id: REPOSITORY }
    expect(isOwnRun({ repository, head_repository: { id: REPOSITORY } })).toBe(true)
    expect(isOwnRun({ repository, head_repository: { id: FORK } })).toBe(false)
    expect(isOwnRun({ repository, head_repository: null })).toBe(false)
    expect(isOwnRun({})).toBe(false)
  })
})

describe('the jobs the suites run in', () => {
  const api = JOBS['restful-booker']

  it('finds the job that tests the API under each name it has had', () => {
    expect(api.variantOf({ name: 'Test and publish Allure report' })).toBe('live')
    expect(api.variantOf({ name: 'Test and build Allure report' })).toBe('live')
    expect(api.variantOf({ name: 'Publish Allure report' })).toBeNull()
  })

  it('leaves a red night of the API suite red when its job passed', () => {
    const jobs = (conclusion) => [{ name: 'Test and build Allure report', conclusion }]
    expect(conclusionOf(api, jobs('success'), 'live')).toBeUndefined()
    expect(conclusionOf(api, jobs('failure'), 'live')).toBe('failure')
    expect(conclusionOf(api, jobs('failure'), 'local')).toBeUndefined()
  })

  it('takes the word of a mobile job either way', () => {
    const jobs = [
      { name: 'Appium / iOS tests (iPhone 16)', conclusion: 'success' },
      { name: 'Espresso / Espresso (Android Emulator)', conclusion: 'failure' },
    ]
    expect(conclusionOf(JOBS.mobile, jobs, 'appium-ios')).toBe('success')
    expect(conclusionOf(JOBS.mobile, jobs, 'espresso')).toBe('failure')
    expect(conclusionOf(JOBS.mobile, jobs, 'xcuitest')).toBeUndefined()
  })
})
