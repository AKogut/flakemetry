import { describe, expect, it, vi } from 'vitest'

import { fetchGate, type Gate, renderGate, runGate, waitForGate } from '../commands/gate'

const blocking: Gate = {
  commitSha: 'abc1234def5678',
  branch: 'feature/login',
  baseBranch: 'main',
  newFailures: 1,
  knownFlakes: 2,
  strictness: 'new',
  verdict: 'block',
  tests: [
    {
      testIdentityId: 'id-1',
      filePath: 'e2e/login.spec.ts',
      title: 'logs in',
      variant: null,
      params: { browser: 'firefox' },
      status: 'fail',
      score: null,
      quarantined: false,
      classification: 'new_failure',
    },
    {
      testIdentityId: 'id-2',
      filePath: 'e2e/cart.spec.ts',
      title: 'adds to cart',
      variant: 'chromium',
      status: 'flaky',
      score: 0.62,
      quarantined: false,
      classification: 'known_flake',
    },
    {
      testIdentityId: 'id-3',
      filePath: 'e2e/pay.spec.ts',
      title: 'pays',
      variant: null,
      status: 'fail',
      score: 0.91,
      quarantined: true,
      classification: 'known_flake',
    },
  ],
}

const passing: Gate = { ...blocking, newFailures: 0, knownFlakes: 0, verdict: 'pass', tests: [] }

const incomplete = (gate: Gate, waiting: boolean, reason: string): Gate => ({
  ...gate,
  progress: { complete: false, waiting, queuedBatches: 0, failedBatches: 0, reason },
})

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const found = (gate: Gate) => json({ found: true, gate, markdown: '### gate' })

const notFound = () => json({ found: false })

const sequence = (...steps: (() => Response)[]) => {
  let call = 0
  return vi.fn(async () => {
    const step = steps[Math.min(call, steps.length - 1)]!
    call += 1
    return step()
  }) as unknown as typeof fetch
}

const callsOf = (fetchImpl: typeof fetch) =>
  (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit][]

const noSleep = async () => undefined

const query = {
  endpoint: 'https://api.test',
  token: 'fmk_x',
  commitSha: 'abc1234',
  baseBranch: 'main',
  strictness: 'new' as const,
}

const params = {
  endpoint: 'https://api.test',
  token: 'fmk_x',
  commit: 'abc1234',
  base: 'main',
  sleep: noSleep,
}

describe('fetchGate', () => {
  it('asks for the commit, the base branch and the strictness with the token', async () => {
    const fetchImpl = sequence(() => found(blocking))

    await fetchGate({ ...query, baseBranch: 'release/1.x', strictness: 'any', fetchImpl })

    const [url, init] = callsOf(fetchImpl)[0]!
    expect(url).toBe(
      'https://api.test/v1/runs/gate?commitSha=abc1234&baseBranch=release%2F1.x&strictness=any',
    )
    expect(init.headers).toEqual({ authorization: 'Bearer fmk_x' })
  })

  it('returns the verdict and the comment the server rendered', async () => {
    const outcome = await fetchGate({ ...query, fetchImpl: sequence(() => found(blocking)) })

    expect(outcome).toEqual({ ok: true, gate: blocking, markdown: '### gate' })
  })

  it('says the run is not processed yet, which a retry may cure', async () => {
    const outcome = await fetchGate({ ...query, fetchImpl: sequence(notFound) })

    expect(outcome).toMatchObject({
      ok: false,
      retry: true,
      reason: expect.stringContaining('abc1234'),
    })
  })

  it('names the commit when the server refuses it', async () => {
    const fetchImpl = sequence(() => json({ error: 'invalid_commit_sha' }, 400))

    const outcome = await fetchGate({ ...query, fetchImpl })

    expect(outcome).toMatchObject({
      ok: false,
      retry: false,
      reason: expect.stringContaining('commit'),
      hint: expect.stringContaining('--commit'),
    })
  })

  it('names the base branch when the server refuses it', async () => {
    const fetchImpl = sequence(() => json({ error: 'invalid_base_branch' }, 400))

    const outcome = await fetchGate({ ...query, fetchImpl })

    expect(outcome).toMatchObject({
      ok: false,
      retry: false,
      reason: expect.stringContaining('base branch'),
      hint: expect.stringContaining('--base'),
    })
  })

  it('calls a rejected token rejected', async () => {
    const outcome = await fetchGate({ ...query, fetchImpl: sequence(() => json({}, 401)) })

    expect(outcome).toMatchObject({
      ok: false,
      retry: false,
      reason: expect.stringContaining('rejected'),
      hint: expect.stringContaining('FLAKEMETRY_TOKEN'),
    })
  })

  it('names both scopes the route accepts when the token has neither', async () => {
    const fetchImpl = sequence(() => json({ error: 'insufficient_scope' }, 403))

    const outcome = await fetchGate({ ...query, fetchImpl })

    expect(outcome).toMatchObject({
      ok: false,
      retry: false,
      reason: expect.stringContaining('not allowed'),
      hint: expect.stringMatching(/"ingest" or "read"/),
    })
  })

  it.each([429, 500, 503])('calls %i worth another attempt', async (status) => {
    const outcome = await fetchGate({ ...query, fetchImpl: sequence(() => json({}, status)) })

    expect(outcome).toMatchObject({
      ok: false,
      retry: true,
      reason: `the server answered ${status}`,
    })
  })

  it.each([400, 500])(
    'gives the reason the server answered %i, without the token',
    async (status) => {
      const answer = { error: 'invalid_strictness', message: `asked with ${query.token}` }

      const outcome = await fetchGate({ ...query, fetchImpl: sequence(() => json(answer, status)) })

      expect(outcome).toMatchObject({ ok: false, retry: status === 500 })
      expect(outcome).toHaveProperty(
        'reason',
        expect.stringContaining(`the server answered ${status}: invalid_strictness: asked with `),
      )
      expect(JSON.stringify(outcome)).not.toContain(query.token)
    },
  )

  it('reports a network failure rather than throwing', async () => {
    const fetchImpl = sequence(() => {
      throw new Error('ECONNREFUSED')
    })

    const outcome = await fetchGate({ ...query, fetchImpl })

    expect(outcome).toMatchObject({ ok: false, retry: true, reason: 'ECONNREFUSED' })
  })
})

describe('waitForGate', () => {
  it('asks again up to the limit while the run is not processed, then gives up', async () => {
    const fetchImpl = sequence(notFound)
    const sleep = vi.fn(async (_ms: number) => undefined)

    const outcome = await waitForGate({ ...query, retries: 3, fetchImpl, sleep })

    expect(outcome).toMatchObject({ ok: false })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(3000)
  })

  it('makes ten attempts unless told otherwise', async () => {
    const fetchImpl = sequence(notFound)

    await waitForGate({ ...query, fetchImpl, sleep: noSleep })

    expect(fetchImpl).toHaveBeenCalledTimes(10)
  })

  it('returns a verdict that arrives on a later attempt', async () => {
    const fetchImpl = sequence(notFound, notFound, () => found(passing))

    const outcome = await waitForGate({ ...query, fetchImpl, sleep: noSleep })

    expect(outcome).toMatchObject({ ok: true, gate: passing })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it.each([400, 401, 403])('stops after one request on %i', async (status) => {
    const fetchImpl = sequence(() => json({}, status))

    const outcome = await waitForGate({ ...query, fetchImpl, sleep: noSleep })

    expect(outcome).toMatchObject({ ok: false, retry: false })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('asks again after 429, a server error and a network error', async () => {
    const fetchImpl = sequence(
      () => json({}, 429),
      () => json({}, 502),
      () => {
        throw new Error('ECONNRESET')
      },
      () => found(passing),
    )

    const outcome = await waitForGate({ ...query, fetchImpl, sleep: noSleep })

    expect(outcome).toMatchObject({ ok: true })
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })
})

describe('runGate', () => {
  it('exits 1 when the gate blocks', async () => {
    const result = await runGate({ ...params, fetchImpl: sequence(() => found(blocking)) })

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('blocked')
    expect(result.stderr).toBe('')
  })

  it('exits 0 when the gate passes', async () => {
    const result = await runGate({ ...params, fetchImpl: sequence(() => found(passing)) })

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('passed')
  })

  it('exits 0 with --strictness off, which only reports', async () => {
    const reported: Gate = { ...blocking, strictness: 'off', verdict: 'pass' }
    const fetchImpl = sequence(() => found(reported))

    const result = await runGate({ ...params, strictness: 'off', fetchImpl })

    expect(result.exitCode).toBe(0)
    expect(callsOf(fetchImpl)[0]![0]).toContain('strictness=off')
  })

  it('refuses an unknown --strictness before any request', async () => {
    const fetchImpl = sequence(() => found(passing))

    const result = await runGate({ ...params, strictness: 'strict', fetchImpl })

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('--strictness must be off, new or any')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses --retries that is not a whole number of 1 or more', async () => {
    const fetchImpl = sequence(() => found(passing))

    const result = await runGate({ ...params, retries: '0', fetchImpl })

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('--retries')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses --json together with --markdown', async () => {
    const fetchImpl = sequence(() => found(passing))

    const result = await runGate({ ...params, json: true, markdown: true, fetchImpl })

    expect(result.exitCode).toBe(1)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('exits 0 with one line on stderr when the run is never processed', async () => {
    const fetchImpl = sequence(notFound)

    const result = await runGate({ ...params, retries: '2', fetchImpl })

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toMatch(/^flakemetry: no gate verdict — .*abc1234.*\n$/)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('exits 1 for a run that is never processed with --fail-on-error', async () => {
    const fetchImpl = sequence(notFound)

    const result = await runGate({ ...params, retries: '2', failOnError: true, fetchImpl })

    expect(result.exitCode).toBe(1)
  })

  it('exits 0 on a refused token, and 1 with --fail-on-error', async () => {
    const refused = () => sequence(() => json({}, 401))

    const quiet = await runGate({ ...params, fetchImpl: refused() })
    const loud = await runGate({ ...params, failOnError: true, fetchImpl: refused() })

    expect(quiet.exitCode).toBe(0)
    expect(quiet.stderr).toContain('the token was rejected (check FLAKEMETRY_TOKEN)')
    expect(loud.exitCode).toBe(1)
  })

  it('exits 0 on a server error, and 1 with --fail-on-error', async () => {
    const failing = () => sequence(() => json({}, 500))
    const once = { ...params, retries: '1' }

    const quiet = await runGate({ ...once, fetchImpl: failing() })
    const loud = await runGate({ ...once, failOnError: true, fetchImpl: failing() })

    expect(quiet.exitCode).toBe(0)
    expect(quiet.stderr).toContain('the server answered 500')
    expect(loud.exitCode).toBe(1)
  })

  it('makes no request without credentials, and exits 1 only with --fail-on-error', async () => {
    const fetchImpl = sequence(() => found(passing))

    const quiet = await runGate({ ...params, token: null, fetchImpl })
    const loud = await runGate({ ...params, endpoint: '', failOnError: true, fetchImpl })

    expect(quiet.exitCode).toBe(0)
    expect(quiet.stderr).toContain('endpoint and token are required')
    expect(loud.exitCode).toBe(1)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('falls back to FLAKEMETRY_COMMIT_SHA for the commit', async () => {
    const fetchImpl = sequence(() => found(passing))

    await runGate({
      ...params,
      commit: undefined,
      env: { FLAKEMETRY_COMMIT_SHA: 'fedcba9', GITLAB_CI: 'true', CI_COMMIT_SHA: '1234567' },
      fetchImpl,
    })

    expect(callsOf(fetchImpl)[0]![0]).toContain('commitSha=fedcba9')
  })

  it('falls back to the commit the CI provider names, as the upload does', async () => {
    const fetchImpl = sequence(() => found(passing))

    await runGate({
      ...params,
      commit: undefined,
      env: { GITLAB_CI: 'true', CI_COMMIT_SHA: '1234567' },
      fetchImpl,
    })

    expect(callsOf(fetchImpl)[0]![0]).toContain('commitSha=1234567')
  })

  it('says the commit is missing when nothing names one', async () => {
    const fetchImpl = sequence(() => found(passing))

    const result = await runGate({ ...params, commit: undefined, env: {}, fetchImpl })

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('pass --commit or set FLAKEMETRY_COMMIT_SHA')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('takes the base branch from FLAKEMETRY_BASE_BRANCH', async () => {
    const fetchImpl = sequence(() => found(passing))

    await runGate({
      ...params,
      base: undefined,
      env: { FLAKEMETRY_BASE_BRANCH: 'develop' },
      fetchImpl,
    })

    expect(callsOf(fetchImpl)[0]![0]).toContain('baseBranch=develop')
  })

  it('says the base branch is missing and never guesses one', async () => {
    const fetchImpl = sequence(() => found(passing))

    const result = await runGate({
      ...params,
      base: undefined,
      env: { GITLAB_CI: 'true', CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main' },
      fetchImpl,
    })

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('pass --base or set FLAKEMETRY_BASE_BRANCH')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('prints the gate unchanged with --json', async () => {
    const result = await runGate({
      ...params,
      json: true,
      fetchImpl: sequence(() => found(blocking)),
    })

    expect(JSON.parse(result.stdout)).toEqual(blocking)
    expect(result.exitCode).toBe(1)
  })

  it('prints the comment the server rendered unchanged with --markdown', async () => {
    const result = await runGate({
      ...params,
      markdown: true,
      fetchImpl: sequence(() => found(blocking)),
    })

    expect(result.stdout).toBe('### gate\n')
    expect(result.exitCode).toBe(1)
  })
})

describe('renderGate', () => {
  it('labels a new failure, a known flake and a quarantined test', () => {
    const lines = [
      'flakemetry: gate blocked against main — 1 new failure(s), 2 known flake(s)',
      '  new failure   n/a  logs in · browser="firefox"  e2e/login.spec.ts',
      '  known flake  0.62  adds to cart · chromium  e2e/cart.spec.ts',
      '  quarantined  0.91  pays  e2e/pay.spec.ts',
    ]

    expect(renderGate(blocking)).toBe(lines.join('\n'))
  })

  it('prints the summary alone when no test failed or flaked', () => {
    expect(renderGate(passing)).toBe(
      'flakemetry: gate passed against main — 0 new failure(s), 0 known flake(s)',
    )
  })
})

describe('a commit whose results are still to come', () => {
  const waiting = incomplete(passing, true, 'shard 2 of 2 has not arrived')

  it('asks again until everything has come, and takes the last verdict', async () => {
    const fetchImpl = sequence(
      () => found(waiting),
      () => found(waiting),
      () => found(blocking),
    )

    const result = await runGate({ ...params, fetchImpl })

    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('gate blocked')
    expect(result.stderr).toBe('')
  })

  it('stops at --retries, and says what is missing instead of passing', async () => {
    const fetchImpl = sequence(() => found(waiting))

    const result = await runGate({ ...params, retries: '4', fetchImpl })

    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('gate incomplete against main')
    expect(result.stdout).not.toContain('passed')
    expect(result.stderr).toBe(
      'flakemetry: no gate verdict — shard 2 of 2 has not arrived (raise --retries to wait longer)\n',
    )
  })

  it('exits 1 on an incomplete verdict with --fail-on-error', async () => {
    const fetchImpl = sequence(() => found(waiting))

    const result = await runGate({ ...params, retries: '1', failOnError: true, fetchImpl })

    expect(result.exitCode).toBe(1)
  })

  it('exits 1 when the results so far already block, and says they are not all', async () => {
    const fetchImpl = sequence(() => found(incomplete(blocking, true, 'shard 2 of 2')))

    const result = await runGate({ ...params, retries: '1', fetchImpl })

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('gate blocked')
    expect(result.stderr).toContain('the verdict is incomplete — shard 2 of 2')
  })

  it('does not wait for a batch that can no longer come', async () => {
    const failed = incomplete(passing, false, '1 batch could not be processed')
    const fetchImpl = sequence(() => found(failed))

    const result = await runGate({ ...params, fetchImpl })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe('flakemetry: no gate verdict — 1 batch could not be processed\n')
  })

  it('keeps the verdict it has when a later request fails', async () => {
    const fetchImpl = sequence(
      () => found(incomplete(blocking, true, 'shard 2 of 2 has not arrived')),
      () => json({}, 503),
    )

    const result = await runGate({ ...params, retries: '3', fetchImpl })

    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('gate blocked')
  })

  it('asks a server that does not tell the progress only once', async () => {
    const fetchImpl = sequence(() => found(passing))

    const result = await runGate({ ...params, fetchImpl })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(result.stdout).toContain('gate passed')
    expect(result.stderr).toBe('')
  })

  it('says what is in the queue when no run is processed at all', async () => {
    const progress = {
      complete: false,
      waiting: true,
      queuedBatches: 2,
      failedBatches: 0,
      reason: '2 batches are still in the queue',
    }
    const fetchImpl = sequence(() => json({ found: false, progress }))

    const result = await runGate({ ...params, retries: '1', fetchImpl })

    expect(result.stderr).toContain(
      'no processed run found for abc1234 yet, 2 batches are still in the queue',
    )
  })

  it('gives the progress to a script with --json', async () => {
    const fetchImpl = sequence(() => found(waiting))

    const result = await runGate({ ...params, retries: '1', json: true, fetchImpl })

    expect((JSON.parse(result.stdout) as Gate).progress?.reason).toBe(
      'shard 2 of 2 has not arrived',
    )
  })
})
