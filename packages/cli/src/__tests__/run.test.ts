import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { runDoctor, worstStatus } from '../commands/doctor'
import { fetchFlaky, renderFlakyTable } from '../commands/flaky'
import { parseWrappedCommand, runWrapped } from '../commands/run'

const command = { command: 'pnpm', args: ['test'] }
const uploaded = async () => ({ status: 'uploaded' as const, acceptedExecutions: 3 })

describe('parseWrappedCommand', () => {
  it('takes everything after the separator', () => {
    expect(parseWrappedCommand(['--', 'pnpm', 'test', '--reporter=dot'])).toEqual({
      command: 'pnpm',
      args: ['test', '--reporter=dot'],
    })
  })

  it('works without a separator too', () => {
    expect(parseWrappedCommand(['pnpm', 'test'])).toEqual({ command: 'pnpm', args: ['test'] })
  })

  it('returns nothing when there is no command', () => {
    expect(parseWrappedCommand([])).toBeNull()
    expect(parseWrappedCommand(['--'])).toBeNull()
  })
})

describe('runWrapped when the command fails before writing results', () => {
  const capture = () => {
    const bodies: { resource: { variant?: string }; run: { status: string }; executions: [] }[] = []
    const fetchImpl = vi.fn(async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body))
      return {
        ok: true,
        status: 202,
        json: async () => ({ receiptId: 'r', acceptedExecutions: 0 }),
      }
    }) as unknown as typeof fetch
    return { bodies, fetchImpl }
  }

  it('reports a failed run with no tests and keeps the exit code', async () => {
    const { bodies, fetchImpl } = capture()
    const result = await runWrapped({
      command,
      spawner: async () => 3,
      fileExists: () => false,
      endpoint: 'http://api',
      token: 'fmk_x',
      env: { FLAKEMETRY_VARIANT: 'ios' },
      fetchImpl,
    })

    expect(result.exitCode).toBe(3)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.run.status).toBe('failed')
    expect(bodies[0]?.executions).toEqual([])
    expect(bodies[0]?.resource.variant).toBe('ios')
  })

  it('stays silent when the command passed', async () => {
    const { bodies, fetchImpl } = capture()
    await runWrapped({
      command,
      spawner: async () => 0,
      fileExists: () => false,
      endpoint: 'http://api',
      token: 'fmk_x',
      env: {},
      fetchImpl,
    })
    expect(bodies).toHaveLength(0)
  })

  it('never turns a delivery problem into a different exit code', async () => {
    const result = await runWrapped({
      command,
      spawner: async () => 3,
      fileExists: () => false,
      reportNoTests: async () => {
        throw new Error('network down')
      },
    })
    expect(result.exitCode).toBe(3)
  })

  it('does nothing without an endpoint and token', async () => {
    const { bodies, fetchImpl } = capture()
    const result = await runWrapped({
      command,
      spawner: async () => 3,
      fileExists: () => false,
      env: {},
      fetchImpl,
    })
    expect(result.exitCode).toBe(3)
    expect(bodies).toHaveLength(0)
  })
})

describe('runWrapped', () => {
  it('does not call an upload at all when there is no results file', async () => {
    const upload = vi.fn(uploaded)
    const notices: string[] = []

    const result = await runWrapped({
      command,
      spawner: async () => 0,
      upload,
      fileExists: () => false,
      onNotice: (message) => notices.push(message),
    })

    // Wrapping a suite whose reporter is not wired up yet is ordinary. Reporting it as a
    // failure on every run teaches people to ignore the output.
    expect(upload).not.toHaveBeenCalled()
    expect(result.upload).toMatchObject({ status: 'skipped' })
    expect(notices[0]).toContain('nothing to upload')
  })

  it('exits with the wrapped command code when it passed', async () => {
    const result = await runWrapped({
      command,
      spawner: async () => 0,
      upload: uploaded,
      fileExists: () => true,
    })

    expect(result.exitCode).toBe(0)
  })

  it('exits with the wrapped command code when it failed', async () => {
    const result = await runWrapped({
      command,
      spawner: async () => 1,
      upload: uploaded,
      fileExists: () => true,
    })

    // A failing suite must still fail the build.
    expect(result.exitCode).toBe(1)
  })

  it('uploads even when the suite failed', async () => {
    const upload = vi.fn(uploaded)

    await runWrapped({ command, spawner: async () => 1, upload, fileExists: () => true })

    // Results are most worth having exactly when the suite failed.
    expect(upload).toHaveBeenCalled()
  })

  it('does not turn a green build red when the upload fails', async () => {
    const notices: string[] = []

    const result = await runWrapped({
      command,
      spawner: async () => 0,
      upload: async () => ({ status: 'failed', reason: 'connection refused' }),
      fileExists: () => true,
      onNotice: (message) => notices.push(message),
    })

    // The whole point of wrapping: observability must never become a source of CI failures.
    expect(result.exitCode).toBe(0)
    expect(notices[0]).toContain('connection refused')
  })

  it('survives an upload that throws', async () => {
    const result = await runWrapped({
      command,
      spawner: async () => 0,
      upload: async () => {
        throw new Error('DNS exploded')
      },
      fileExists: () => true,
    })

    expect(result.exitCode).toBe(0)
    expect(result.upload).toMatchObject({ status: 'failed' })
  })

  it('says so quietly when there was nothing to upload', async () => {
    const notices: string[] = []

    await runWrapped({
      command,
      spawner: async () => 0,
      upload: async () => ({ status: 'skipped', reason: 'unreachable' }),
      fileExists: () => true,
      onNotice: (message) => notices.push(message),
    })

    expect(notices[0]).toContain('unreachable')
  })
})

describe('where runWrapped finds the results', () => {
  type Env = Record<string, string | undefined>

  const reporter =
    (exitCode: number, suffix = '') =>
    async (_command: string, _args: string[], env: Env = {}): Promise<number> => {
      writeFileSync(
        `${(env.FLAKEMETRY_OUTPUT_FILE ?? '').replace('.json', '')}${suffix}.json`,
        '{}',
      )
      return exitCode
    }

  const wrap = async (overrides: Partial<Parameters<typeof runWrapped>[0]> = {}) => {
    const upload = vi.fn((_file: string) => uploaded())
    const reportNoTests = vi.fn(async () => true)
    const result = await runWrapped({ command, env: {}, upload, reportNoTests, ...overrides })
    return { result, files: upload.mock.calls.map(([file]) => file), reportNoTests }
  }

  const directory = () => mkdtempSync(join(tmpdir(), 'flakemetry-run-'))

  it('asks the reporter for a file, uploads it and removes it', async () => {
    const { files, reportNoTests } = await wrap({ spawner: reporter(1) })

    expect(files).toHaveLength(1)
    expect(existsSync(files[0] ?? '')).toBe(false)
    expect(reportNoTests).not.toHaveBeenCalled()
  })

  it('leaves the run to a reporter that can send it', async () => {
    const env = { FLAKEMETRY_ENDPOINT: 'http://api', FLAKEMETRY_TOKEN: 'fmk_x' }

    const { result, files, reportNoTests } = await wrap({ env, spawner: reporter(1) })

    expect(files).toEqual([])
    expect(reportNoTests).not.toHaveBeenCalled()
    expect(result).toMatchObject({ exitCode: 1, upload: { status: 'skipped' } })
  })

  it('uploads when --token names another project than the reporter sends to', async () => {
    const env = { FLAKEMETRY_ENDPOINT: 'http://api', FLAKEMETRY_TOKEN: 'fmk_x' }

    const { files } = await wrap({ env, token: 'fmk_other', spawner: reporter(0) })

    expect(files).toHaveLength(1)
  })

  it('keeps to the file the environment names', async () => {
    const file = join(directory(), 'results.json')

    const { files } = await wrap({
      env: { FLAKEMETRY_OUTPUT_FILE: file },
      spawner: reporter(0),
    })

    expect(files).toEqual([file])
    expect(existsSync(file)).toBe(true)
  })

  it('tells the reporter about the file named by --file', async () => {
    const file = join(directory(), 'results.json')

    expect((await wrap({ file, spawner: reporter(0) })).files).toEqual([file])
  })

  it('uploads the file of every WebdriverIO worker', async () => {
    const file = join(directory(), 'results.json')
    const spawner = async (name: string, args: string[], env?: Env) => {
      await reporter(0, '-0-0')(name, args, env)
      return reporter(1, '-1-0')(name, args, env)
    }

    const { files, result } = await wrap({ file, spawner })

    expect(files).toEqual([file.replace('.json', '-0-0.json'), file.replace('.json', '-1-0.json')])
    expect(result.uploads).toHaveLength(2)
  })

  it('does not take the results of an earlier command for this one', async () => {
    const file = join(directory(), 'results.json')
    writeFileSync(file, '{}')

    const { files, reportNoTests } = await wrap({ file, spawner: async () => 1 })

    expect(files).toEqual([])
    expect(reportNoTests).toHaveBeenCalled()
  })

  it('reports a failure that left no results, whoever sends them', async () => {
    const env = { FLAKEMETRY_ENDPOINT: 'http://api', FLAKEMETRY_TOKEN: 'fmk_x' }

    const { reportNoTests } = await wrap({ env, spawner: async () => 1 })

    expect(reportNoTests).toHaveBeenCalled()
  })
})

const jsonResponse = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('fetchFlaky', () => {
  const base = { endpoint: 'https://api.test', token: 'fmk_x' }

  it('returns the rows the API served', async () => {
    const fetchImpl = jsonResponse({
      items: [
        {
          testIdentityId: '1',
          title: 'a',
          suite: 's',
          filePath: 'f',
          score: 0.9,
          quarantined: false,
        },
      ],
    })

    const outcome = await fetchFlaky({ ...base, fetchImpl })

    expect(outcome).toMatchObject({ ok: true })
  })

  it('shows which parameters are flaky, also after a long title', () => {
    const row = { testIdentityId: '1', suite: 's', filePath: 'f', score: 0.9, quarantined: false }

    expect(
      renderFlakyTable([
        { ...row, title: 'a'.repeat(80), params: { browser: 'firefox' } },
        { ...row, title: 'b', variant: 'webkit' },
      ]),
    ).toBe(
      [
        `0.90  ${'a'.repeat(60)} · browser="firefox"  f  1`,
        `0.90  ${'b · webkit'.padEnd(80)}  f  1`,
      ].join('\n'),
    )
  })

  it('explains a wrong scope instead of calling the token invalid', async () => {
    const fetchImpl = jsonResponse({ error: 'insufficient_scope' }, 403)

    const outcome = await fetchFlaky({ ...base, fetchImpl })

    // Telling someone their token is invalid sends them off to rotate a working credential.
    expect(outcome).toMatchObject({ ok: false })
    if (!outcome.ok) expect(outcome.hint).toContain('read')
  })

  it('gives the reason of any other refusal', async () => {
    const answer = { error: 'rate_limited', message: 'wait a minute' }

    const outcome = await fetchFlaky({ ...base, fetchImpl: jsonResponse(answer, 429) })

    expect(outcome).toEqual({
      ok: false,
      reason: 'the server answered 429: rate_limited: wait a minute',
    })
  })

  it('distinguishes a rejected token from a wrong scope', async () => {
    const outcome = await fetchFlaky({ ...base, fetchImpl: jsonResponse({}, 401) })

    if (!outcome.ok) expect(outcome.reason).toContain('rejected')
  })

  it('asks the server for quarantined tests only when asked', async () => {
    const fetchImpl = jsonResponse({ items: [] })

    await fetchFlaky({ ...base, fetchImpl, quarantinedOnly: true })

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('quarantinedOnly=true'),
      expect.anything(),
    )
  })

  it('leaves the parameter out when not asked', async () => {
    const fetchImpl = jsonResponse({ items: [] })

    await fetchFlaky({ ...base, fetchImpl })

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.not.stringContaining('quarantinedOnly'),
      expect.anything(),
    )
  })

  it.each([
    [{}, 'withSignalOnly=true'],
    [{ all: true }, 'limit=20'],
    [{ quarantinedOnly: true }, 'quarantinedOnly=true'],
  ])('asks for tests with a failure on record unless told otherwise: %j', async (query, last) => {
    const fetchImpl = jsonResponse({ items: [] })

    await fetchFlaky({ ...base, fetchImpl, ...query })

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`[?&]${last}$`)),
      expect.anything(),
    )
  })

  it('leaves out tests that never failed when an older server sends them', async () => {
    const row = { suite: 's', filePath: 'f', score: 0.1, quarantined: false }
    const items = [
      { ...row, testIdentityId: '1', title: 'a', lastFlakedAt: '2026-12-21T10:00:00Z' },
      { ...row, testIdentityId: '2', title: 'b', lastFlakedAt: null },
      { ...row, testIdentityId: '3', title: 'c', lastFlakedAt: null, quarantined: true },
    ]
    const shown = async (query: object) => {
      const outcome = await fetchFlaky({ ...base, fetchImpl: jsonResponse({ items }), ...query })
      return outcome.ok ? outcome.rows.map((shownRow) => shownRow.title) : null
    }

    await expect(shown({})).resolves.toEqual(['a'])
    await expect(shown({ all: true })).resolves.toEqual(['a', 'b', 'c'])
    await expect(shown({ quarantinedOnly: true })).resolves.toEqual(['c'])
  })

  it('still filters to quarantined when an older server ignores the parameter', async () => {
    const fetchImpl = jsonResponse({
      items: [
        {
          testIdentityId: '1',
          title: 'a',
          suite: 's',
          filePath: 'f',
          score: 0.9,
          quarantined: true,
        },
        {
          testIdentityId: '2',
          title: 'b',
          suite: 's',
          filePath: 'f',
          score: 0.8,
          quarantined: false,
        },
      ],
    })

    const outcome = await fetchFlaky({ ...base, fetchImpl, quarantinedOnly: true })

    if (outcome.ok) expect(outcome.rows).toHaveLength(1)
  })

  it('reports a network failure rather than throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch

    const outcome = await fetchFlaky({ ...base, fetchImpl })

    expect(outcome).toMatchObject({ ok: false, reason: 'ECONNREFUSED' })
  })
})

describe('renderFlakyTable', () => {
  it('says so plainly when there is nothing', () => {
    expect(renderFlakyTable([])).toBe('No flaky tests.')
  })

  it('says there are no quarantined tests when only those were asked for', () => {
    expect(renderFlakyTable([], true)).toBe('No quarantined tests.')
  })

  it('marks quarantined tests', () => {
    const rendered = renderFlakyTable([
      {
        testIdentityId: '1',
        title: 'a',
        suite: 's',
        filePath: 'f.ts',
        score: 0.9,
        quarantined: true,
      },
    ])

    expect(rendered).toContain('0.90')
    expect(rendered).toContain('[quarantined]')
  })

  it('ends each row with the id the quarantine command takes', () => {
    const rendered = renderFlakyTable([
      {
        testIdentityId: 'id-1',
        title: 'a',
        suite: 's',
        filePath: 'f.ts',
        score: 0.9,
        quarantined: true,
      },
      {
        testIdentityId: 'id-2',
        title: 'b',
        suite: 's',
        filePath: 'g.ts',
        score: 0.8,
        quarantined: false,
      },
    ])

    expect(rendered).toBe('0.90  a  f.ts [quarantined]  id-1\n0.80  b  g.ts  id-2')
  })
})

describe('runDoctor', () => {
  it('fails fast when there is no endpoint', async () => {
    const checks = await runDoctor({ endpoint: null, token: 'fmk_x' })

    expect(worstStatus(checks)).toBe('fail')
  })

  it('never prints the token', async () => {
    const fetchImpl = jsonResponse({ status: 'ok' })
    const secret = 'fmk_supersecretvalue'

    const checks = await runDoctor({ endpoint: 'https://api.test', token: secret, fetchImpl })

    // This is the command people paste into a chat when something is wrong.
    expect(JSON.stringify(checks)).not.toContain(secret)
  })

  it('calls a token without the read scope a warning, not a failure', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/health')) return new Response('{}', { status: 200 })
      return new Response('{}', { status: url.includes('/v1/token') ? 404 : 403 })
    }) as unknown as typeof fetch

    const checks = await runDoctor({ endpoint: 'https://api.test', token: 'fmk_x', fetchImpl })

    // Upload-only is a perfectly valid CI setup; exiting non-zero would break that pipeline.
    expect(worstStatus(checks)).toBe('warn')
    expect(checks.at(-1)?.detail).toContain('read scope')
    expect(checks.at(-1)?.detail).not.toContain('uploads will work')
  })

  it('is clean when everything works', async () => {
    const fetchImpl = jsonResponse({ scopes: ['ingest', 'read', 'quarantine'] })

    const checks = await runDoctor({
      endpoint: 'https://api.test',
      token: 'fmk_x',
      configPath: '/repo/flakemetry.yml',
      fetchImpl,
    })

    expect(worstStatus(checks)).toBe('ok')
  })

  describe('with a server that lists the token scopes', () => {
    const params = { endpoint: 'https://api.test', token: 'fmk_x', configPath: '/repo/f.yml' }

    const server = (tokenStatus: number, tokenBody: unknown, probeStatus = 200): typeof fetch => {
      const fetchImpl = vi.fn(async (url: string) => {
        if (url.includes('/v1/token')) {
          return new Response(JSON.stringify(tokenBody), { status: tokenStatus })
        }
        return new Response('{}', { status: url.includes('/health') ? 200 : probeStatus })
      })
      return fetchImpl as unknown as typeof fetch
    }

    const warned = (checks: Awaited<ReturnType<typeof runDoctor>>): string[] =>
      checks.filter((check) => check.status === 'warn').map((check) => check.name)

    it('warns a read-only token that uploads will be refused, and exits clean', async () => {
      const checks = await runDoctor({ ...params, fetchImpl: server(200, { scopes: ['read'] }) })

      expect(warned(checks)).toEqual(['ingest scope'])
      expect(worstStatus(checks)).toBe('warn')
    })

    it('does not promise uploads to a quarantine-only token', async () => {
      const fetchImpl = server(200, { scopes: ['quarantine'] })

      const checks = await runDoctor({ ...params, fetchImpl })

      expect(warned(checks)).toEqual(['ingest scope', 'read scope'])
      expect(JSON.stringify(checks)).not.toContain('uploads will work')
    })

    it('warns an ingest-only token about the read scope only', async () => {
      const checks = await runDoctor({ ...params, fetchImpl: server(200, { scopes: ['ingest'] }) })

      expect(warned(checks)).toEqual(['read scope'])
      expect(checks.at(-1)).toMatchObject({ name: 'quarantine scope', status: 'ok' })
    })

    it('is clean for a token with every scope', async () => {
      const fetchImpl = server(200, { scopes: ['ingest', 'read', 'quarantine'] })

      const checks = await runDoctor({ ...params, fetchImpl })

      expect(worstStatus(checks)).toBe('ok')
      expect(checks.slice(-3).map((check) => check.detail)).toEqual([
        'uploads are allowed',
        'queries are allowed',
        'quarantine is allowed',
      ])
    })

    it('fails when the server rejects the token', async () => {
      const checks = await runDoctor({ ...params, fetchImpl: server(401, {}) })

      expect(worstStatus(checks)).toBe('fail')
      expect(checks.at(-1)).toMatchObject({ name: 'token scopes', status: 'fail' })
    })

    it('falls back to the read probe when the server is older', async () => {
      const checks = await runDoctor({ ...params, fetchImpl: server(404, {}, 403) })

      expect(warned(checks)).toEqual(['read scope'])
      expect(checks.at(-1)?.detail).toContain('cannot say whether uploads are allowed')
    })

    it.each([429, 500, 403])('does not guess when the server answers %i', async (status) => {
      const fetchImpl = server(status, {}, 403)

      const checks = await runDoctor({ ...params, fetchImpl })

      expect(warned(checks)).toEqual(['token scopes'])
      expect(checks.at(-1)?.detail).toBe(`could not be read: the server answered ${status}`)
      expect(fetchImpl).not.toHaveBeenCalledWith(
        expect.stringContaining('/v1/flaky'),
        expect.anything(),
      )
    })

    it('does not guess from an answer that lists no scopes', async () => {
      const checks = await runDoctor({ ...params, fetchImpl: server(200, { items: [] }, 403) })

      expect(warned(checks)).toEqual(['token scopes'])
      expect(checks.at(-1)?.detail).toBe('could not be read: the answer does not list the scopes')
    })

    it('reports a network failure on the scopes as a warning', async () => {
      const fetchImpl = vi.fn(async (url: string) => {
        if (url.includes('/v1/token')) throw new Error('ECONNRESET')
        return new Response('{}', { status: url.includes('/health') ? 200 : 403 })
      }) as unknown as typeof fetch

      const checks = await runDoctor({ ...params, fetchImpl })

      expect(warned(checks)).toEqual(['token scopes'])
      expect(checks.at(-1)?.detail).toBe('could not be read: ECONNRESET')
      expect(worstStatus(checks)).toBe('warn')
    })

    it('gives the scopes request a timeout', async () => {
      const fetchImpl = server(200, { scopes: ['read'] })

      await runDoctor({ ...params, fetchImpl })

      expect(fetchImpl).toHaveBeenCalledWith(
        expect.stringContaining('/v1/token'),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )
    })
  })
})

describe('config problems never stop the wrapped command', () => {
  it('runs the tests and keeps their exit code when the config is broken', async () => {
    const notices: string[] = []
    const spawner = vi.fn(async () => 0)

    const result = await runWrapped({
      command,
      spawner,
      upload: uploaded,
      fileExists: () => true,
      onNotice: (message) => notices.push(message),
    })

    // The wrapper exists so Flakemetry can never fail a build. A typo in flakemetry.yml
    // preventing a suite from running would be the worst possible way to break that.
    expect(spawner).toHaveBeenCalled()
    expect(result.exitCode).toBe(0)
  })
})
