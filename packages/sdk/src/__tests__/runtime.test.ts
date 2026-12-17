import { describe, expect, it } from 'vitest'

import { computeFingerprint } from '../fingerprint'
import { TestRunRecorder } from '../recorder'
import {
  assertConformantBatch,
  buildIdempotencyKey,
  resolveRunContext,
  scopeKeyToContent,
} from '../runtime'

describe('resolveRunContext', () => {
  it('reads github actions context including pr number from the ref', () => {
    const context = resolveRunContext({
      GITHUB_ACTIONS: 'true',
      GITHUB_SHA: 'abc1234',
      GITHUB_REF_NAME: 'feat/login',
      GITHUB_RUN_ID: '9000001',
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_REF: 'refs/pull/42/merge',
      FLAKEMETRY_PROJECT: 'acme/web',
    })
    expect(context.ciProvider).toBe('github_actions')
    expect(context.trigger).toBe('pull_request')
    expect(context.commitSha).toBe('abc1234')
    expect(context.prNumber).toBe(42)
    expect(context.project).toBe('acme/web')
  })

  it('captures shard index and total when the run is sharded', () => {
    const context = resolveRunContext(
      { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '9000001' },
      { current: 2, total: 4 },
    )
    expect(context.shardIndex).toBe(2)
    expect(context.shardTotal).toBe(4)
  })

  it('reads the shard from FLAKEMETRY_SHARD_INDEX and FLAKEMETRY_SHARD_TOTAL', () => {
    const env = { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '9000001' }
    const first = resolveRunContext({
      ...env,
      FLAKEMETRY_SHARD_INDEX: '1',
      FLAKEMETRY_SHARD_TOTAL: '2',
    })
    const second = resolveRunContext({
      ...env,
      FLAKEMETRY_SHARD_INDEX: '2',
      FLAKEMETRY_SHARD_TOTAL: '2',
    })

    expect(first.shardIndex).toBe(1)
    expect(second.shardTotal).toBe(2)
    expect(buildIdempotencyKey(first, env)).not.toBe(buildIdempotencyKey(second, env))
  })

  it("prefers the runner's own shard over the environment", () => {
    const context = resolveRunContext(
      { FLAKEMETRY_SHARD_INDEX: '1', FLAKEMETRY_SHARD_TOTAL: '4' },
      { current: 3, total: 4 },
    )
    expect(context.shardIndex).toBe(3)
  })

  it.each([
    ['only one of the pair', { FLAKEMETRY_SHARD_INDEX: '2' }],
    ['an index past the total', { FLAKEMETRY_SHARD_INDEX: '5', FLAKEMETRY_SHARD_TOTAL: '4' }],
    ['a zero index', { FLAKEMETRY_SHARD_INDEX: '0', FLAKEMETRY_SHARD_TOTAL: '4' }],
    ['a total of one', { FLAKEMETRY_SHARD_INDEX: '1', FLAKEMETRY_SHARD_TOTAL: '1' }],
  ])('treats %s as unsharded', (_label, env) => {
    expect(resolveRunContext(env).shardIndex).toBeNull()
  })

  it('ignores a single-shard run', () => {
    const context = resolveRunContext({ GITHUB_ACTIONS: 'true' }, { current: 1, total: 1 })
    expect(context.shardIndex).toBeNull()
    expect(context.shardTotal).toBeNull()
  })

  it('falls back to local defaults off CI', () => {
    const context = resolveRunContext({})
    expect(context.ciProvider).toBe('local')
    expect(context.trigger).toBe('manual')
    expect(context.prNumber).toBeNull()
  })

  it('treats empty-string env vars as absent', () => {
    const context = resolveRunContext({
      GITHUB_SHA: '',
      GITHUB_REF_NAME: '',
      FLAKEMETRY_COMMIT_SHA: 'deadbeef',
    })
    expect(context.commitSha).toBe('deadbeef')
    expect(context.branch).toBe('local')
  })
})

describe('a variant', () => {
  const context = {
    project: 'acme/web',
    commitSha: 'abc',
    branch: 'main',
    ciProvider: 'github_actions' as const,
    trigger: 'push' as const,
    ciRunId: '9000001',
    prNumber: null,
  }
  const test_ = (variant?: string, params?: Record<string, string>) => ({
    filePath: 'a.spec.ts',
    suite: '',
    title: 'logs in',
    variant,
    params,
    status: 'pass' as const,
    startedAt: new Date(0),
    durationMs: 1,
  })

  it('comes from FLAKEMETRY_VARIANT for any runner', () => {
    expect(resolveRunContext({ FLAKEMETRY_VARIANT: 'ios' }).variant).toBe('ios')
    expect(resolveRunContext({}).variant).toBeNull()
  })

  it('gives each variant of a test its own identity', () => {
    const recorder = new TestRunRecorder(context)
    const chromium = recorder.record(test_('chromium'))
    const webkit = recorder.record(test_('webkit'))
    const plain = recorder.record(test_())

    expect(chromium.fingerprint).not.toBe(webkit.fingerprint)
    expect(plain.fingerprint).not.toBe(chromium.fingerprint)
    expect(plain.params).toBeUndefined()
  })

  it('leaves a test with no variant on its existing identity', () => {
    const recorder = new TestRunRecorder(context)
    const plain = recorder.record(test_())

    expect(plain.fingerprint).toBe(
      computeFingerprint({ filePath: 'a.spec.ts', suite: '', title: 'logs in', paramsHash: null }),
    )
  })

  it('keeps the parameters a test already had', () => {
    const recorded = new TestRunRecorder(context).record(test_('webkit', { size: 'small' }))
    expect(recorded.params).toEqual({ size: 'small', variant: 'webkit' })
  })

  it('combines the run variant with the one the runner reports', () => {
    const recorded = new TestRunRecorder({ ...context, variant: 'linux' }).record(test_('webkit'))
    expect(recorded.params).toEqual({ variant: 'linux/webkit' })
  })

  it('is part of the key, so reports from two platforms do not collide even on an older server', () => {
    expect(buildIdempotencyKey({ ...context, variant: 'api 35/x86' }, {})).toBe(
      'github_actions-9000001-1-api-35-x86',
    )
  })
})

describe('scopeKeyToContent', () => {
  const context = {
    project: 'acme/web',
    commitSha: 'abc',
    branch: 'main',
    ciProvider: 'github_actions' as const,
    trigger: 'push' as const,
    ciRunId: '9000001',
    prNumber: null,
  }
  const recorderWith = (
    durationMs: number,
    overrides: Partial<typeof context> & { shardIndex?: number } = {},
    startedAt = new Date(0),
  ) => {
    const recorder = new TestRunRecorder({ ...context, ...overrides })
    recorder.record({
      filePath: 'a.spec.ts',
      suite: '',
      title: 'logs in',
      status: 'pass',
      startedAt,
      durationMs,
    })
    return recorder
  }

  it('gives each job of a matrix its own key, so their artifacts cannot overwrite each other', () => {
    const chromium = scopeKeyToContent('github_actions-9000001-1', recorderWith(100), {})
    const webkit = scopeKeyToContent('github_actions-9000001-1', recorderWith(200), {})

    expect(chromium).not.toBe(webkit)
    expect(chromium.startsWith('github_actions-9000001-1-')).toBe(true)
  })

  it('derives the same key from the same results, so a re-delivery is still recognised', () => {
    expect(scopeKeyToContent('github_actions-9000001-1', recorderWith(100), {})).toBe(
      scopeKeyToContent('github_actions-9000001-1', recorderWith(100), {}),
    )
  })

  it('tells two jobs with the same shard number apart, such as one shard in two browsers', () => {
    const key = 'github_actions-9000001-1-shard2'
    const chromium = scopeKeyToContent(key, recorderWith(100, { shardIndex: 2 }), {})
    const webkit = scopeKeyToContent(key, recorderWith(200, { shardIndex: 2 }), {})

    expect(chromium).toMatch(/^github_actions-9000001-1-shard2-[0-9a-f]{12}$/)
    expect(webkit).not.toBe(chromium)
    expect(scopeKeyToContent(key, recorderWith(100, { shardIndex: 2 }), {})).toBe(chromium)
  })

  it('tells two jobs apart when their tests are so fast that every duration is the same', () => {
    const key = 'github_actions-9000001-1-shard2'
    const early = recorderWith(1, { shardIndex: 2 }, new Date(1_000))
    const late = recorderWith(1, { shardIndex: 2 }, new Date(1_250))

    expect(scopeKeyToContent(key, early, {})).not.toBe(scopeKeyToContent(key, late, {}))
  })

  it('keeps the key of a shard that ran no tests, because there is nothing to digest', () => {
    const key = 'github_actions-9000001-1-shard2'
    const empty = new TestRunRecorder({ ...context, shardIndex: 2 })
    expect(scopeKeyToContent(key, empty, {})).toBe(key)
  })

  it('leaves an explicit key alone, because the person setting it chose it', () => {
    const env = { FLAKEMETRY_IDEMPOTENCY_KEY: 'custom-key-1234' }
    const sharded = recorderWith(100, { shardIndex: 2 })
    expect(scopeKeyToContent('custom-key-1234', recorderWith(100), env)).toBe('custom-key-1234')
    expect(scopeKeyToContent('custom-key-1234', sharded, env)).toBe('custom-key-1234')
  })

  it('stays within the longest key the batch schema accepts', () => {
    const key = scopeKeyToContent('k'.repeat(128), recorderWith(100), {})
    expect(key.length).toBeLessThanOrEqual(128)
  })

  it('still names the shard when the key has to be cut', () => {
    const keyOf = (shardIndex: number) =>
      scopeKeyToContent(`${'k'.repeat(114)}-shard${shardIndex}`, recorderWith(100), {})
    expect(keyOf(1)).not.toBe(keyOf(2))
    expect(keyOf(1).length).toBeLessThanOrEqual(128)
  })
})

describe('buildIdempotencyKey', () => {
  const base = {
    project: 'acme/web',
    commitSha: 'abc',
    branch: 'main',
    ciProvider: 'github_actions' as const,
    trigger: 'push' as const,
    ciRunId: '9000001',
    prNumber: null,
  }

  it('derives a stable key from the ci run and attempt', () => {
    expect(buildIdempotencyKey(base, { GITHUB_RUN_ATTEMPT: '2' })).toBe('github_actions-9000001-2')
  })

  it('gives each parallel shard a distinct key so they do not overwrite each other', () => {
    const shardOne = buildIdempotencyKey({ ...base, shardIndex: 1, shardTotal: 3 }, {})
    const shardTwo = buildIdempotencyKey({ ...base, shardIndex: 2, shardTotal: 3 }, {})
    expect(shardOne).toBe('github_actions-9000001-1-shard1')
    expect(shardTwo).toBe('github_actions-9000001-1-shard2')
    expect(shardOne).not.toBe(shardTwo)
  })

  it('honors an explicit override', () => {
    expect(buildIdempotencyKey(base, { FLAKEMETRY_IDEMPOTENCY_KEY: 'custom-key-1234' })).toBe(
      'custom-key-1234',
    )
  })

  it('generates a local key when there is no ci run id', () => {
    const key = buildIdempotencyKey({ ...base, ciRunId: null }, {})
    expect(key.startsWith('local-')).toBe(true)
    expect(key.length).toBeGreaterThanOrEqual(8)
  })
})

describe('assertConformantBatch', () => {
  const execution = {
    filePath: 'e2e/login.spec.ts',
    suite: 'auth',
    title: 'logs in',
    status: 'pass' as const,
    attempt: 1,
    startedAt: new Date('2026-07-16T10:00:00Z'),
    durationMs: 100,
  }

  it('accepts a batch with identity-bearing executions', () => {
    expect(() =>
      assertConformantBatch({
        contractVersion: '0.1.0',
        idempotencyKey: 'k',
        resource: { ciProvider: 'local', commitSha: 'abc', branch: 'main', trigger: 'manual' },
        run: { status: 'passed', startedAt: execution.startedAt },
        executions: [execution],
      }),
    ).not.toThrow()
  })

  it('rejects an empty batch and a missing identity', () => {
    const empty = {
      contractVersion: '0.1.0',
      idempotencyKey: 'k',
      resource: {
        ciProvider: 'local' as const,
        commitSha: 'abc',
        branch: 'main',
        trigger: 'manual' as const,
      },
      run: { status: 'passed' as const, startedAt: execution.startedAt },
      executions: [],
    }
    expect(() => assertConformantBatch(empty)).toThrow()
    expect(() =>
      assertConformantBatch({ ...empty, executions: [{ ...execution, title: '' }] }),
    ).toThrow()
  })
})

describe('detecting CI providers other than GitHub', () => {
  it('reads a GitLab pipeline', () => {
    const context = resolveRunContext({
      GITLAB_CI: 'true',
      CI_COMMIT_SHA: 'aaaa111bbbb222',
      CI_COMMIT_REF_NAME: 'feature/checkout',
      CI_PIPELINE_ID: '55',
      CI_PIPELINE_SOURCE: 'merge_request_event',
      CI_MERGE_REQUEST_IID: '9',
    })

    expect(context.ciProvider).toBe('gitlab_ci')
    expect(context.commitSha).toBe('aaaa111bbbb222')
    expect(context.branch).toBe('feature/checkout')
    expect(context.trigger).toBe('pull_request')
    expect(context.prNumber).toBe(9)
    expect(context.ciRunId).toBe('55')
  })

  it('reads a CircleCI build, counting containers from one', () => {
    const context = resolveRunContext({
      CIRCLECI: 'true',
      CIRCLE_SHA1: 'ccc333ddd444',
      CIRCLE_BRANCH: 'main',
      CIRCLE_WORKFLOW_ID: 'wf-1',
      CIRCLE_PULL_REQUEST: 'https://github.com/acme/web/pull/42',
      CIRCLE_NODE_INDEX: '0',
      CIRCLE_NODE_TOTAL: '4',
    })

    expect(context.ciProvider).toBe('circleci')
    expect(context.prNumber).toBe(42)
    // CircleCI numbers containers from zero and Flakemetry from one; shipping the raw
    // value would put two different shards under the same index across providers.
    expect(context.shardIndex).toBe(1)
    expect(context.shardTotal).toBe(4)
  })

  it('reads a Jenkins build', () => {
    const context = resolveRunContext({
      JENKINS_URL: 'https://ci.example.com/',
      GIT_COMMIT: 'eee555fff666',
      BRANCH_NAME: 'release/1.2',
      BUILD_ID: '312',
      CHANGE_ID: '77',
    })

    expect(context.ciProvider).toBe('jenkins')
    expect(context.commitSha).toBe('eee555fff666')
    expect(context.branch).toBe('release/1.2')
    expect(context.trigger).toBe('pull_request')
    expect(context.prNumber).toBe(77)
  })

  it('gives each provider a distinct idempotency key for the same run id', () => {
    const gitlab = { GITLAB_CI: 'true', CI_PIPELINE_ID: '7', CI_JOB_ID: '1' }
    const circle = { CIRCLECI: 'true', CIRCLE_WORKFLOW_ID: '7', CIRCLE_BUILD_NUM: '1' }

    expect(buildIdempotencyKey(resolveRunContext(gitlab), gitlab)).not.toBe(
      buildIdempotencyKey(resolveRunContext(circle), circle),
    )
  })

  it('still falls back to local when no CI is present', () => {
    const context = resolveRunContext({})
    expect(context.ciProvider).toBe('local')
    expect(context.commitSha).toBe('0000000')
    expect(context.trigger).toBe('manual')
  })
})
