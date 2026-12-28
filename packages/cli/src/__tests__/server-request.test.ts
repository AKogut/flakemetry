import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchFlaky } from '../commands/flaky'
import { fetchGate, runGate, waitForGate } from '../commands/gate'
import { setQuarantineState } from '../commands/quarantine'
import { buildProgram } from '../index'

const token = 'fmk_x'
const gate = { commitSha: 'abc1234', baseBranch: 'main', strictness: 'new' as const }
const NOT_JSON = '<html>Sign in</html>'

type Ask = (target: { endpoint: string; timeoutMs?: number }) => Promise<unknown>

const commands: { name: string; ask: Ask }[] = [
  { name: 'gate', ask: (target) => fetchGate({ ...target, token, ...gate }) },
  { name: 'flaky', ask: (target) => fetchFlaky({ ...target, token }) },
  {
    name: 'quarantine',
    ask: (target) =>
      setQuarantineState({ ...target, token, testIdentityId: 'id', decision: 'quarantined' }),
  },
]

describe('a server that is not a working Flakemetry', () => {
  let server: Server
  let endpoint: string
  let requests: number
  let answer: string | null

  beforeEach(async () => {
    requests = 0
    answer = null
    server = createServer((_request, response) => {
      requests += 1
      if (answer !== null) response.end(answer)
    })
    await new Promise<void>((ready) => {
      server.listen(0, '127.0.0.1', ready)
    })
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    process.exitCode = undefined
    server.closeAllConnections()
    await new Promise((closed) => {
      server.close(closed)
    })
  })

  it.each(commands)('$name stops waiting for an answer that never comes', async ({ ask }) => {
    expect(await ask({ endpoint, timeoutMs: 50 })).toMatchObject({
      ok: false,
      reason: `no answer from ${endpoint} in 0.05 s`,
    })
  })

  it.each(commands)('$name stops waiting for an answer that never ends', async ({ ask }) => {
    server.removeAllListeners('request')
    server.on('request', (_request, response) => response.write('{'))

    expect(await ask({ endpoint, timeoutMs: 50 })).toMatchObject({
      ok: false,
      reason: `no answer from ${endpoint} in 0.05 s`,
    })
  })

  it('stops asking for the gate after three requests without an answer', async () => {
    const sleep = async () => undefined

    const outcome = await waitForGate({ endpoint, token, ...gate, timeoutMs: 50, sleep })

    expect(outcome).toMatchObject({ ok: false, reason: expect.stringContaining('no answer') })
    expect(requests).toBe(3)
  })

  it.each(commands)('$name gives each request 30 seconds', async ({ ask }) => {
    answer = NOT_JSON
    const timeout = vi.spyOn(AbortSignal, 'timeout')

    await ask({ endpoint })

    expect(timeout.mock.calls).toEqual([[30_000]])
  })

  it.each(['<html>Sign in</html>', '', 'null', '[]', '{}', '"ok"'])(
    'no command takes %j for an answer of Flakemetry',
    async (body) => {
      answer = body

      for (const { ask } of commands) {
        expect(await ask({ endpoint })).toMatchObject({
          ok: false,
          reason: 'the answer did not come from Flakemetry',
          hint: expect.stringContaining('FLAKEMETRY_ENDPOINT'),
        })
      }
    },
  )

  it.each(['flakemetry.example.test', 'flakemetry.example.test:4000', 'ftp://example.test', '/'])(
    'no command makes a request to the endpoint %j',
    async (wrong) => {
      for (const { ask } of commands) {
        expect(await ask({ endpoint: wrong })).toMatchObject({
          ok: false,
          reason: 'the endpoint is not an http or https address',
        })
      }
    },
  )

  it('keeps the build green when the endpoint of the gate is wrong', async () => {
    const params = { endpoint: 'flakemetry.example.test', token, commit: 'abc1234', base: 'main' }

    expect(await runGate(params)).toEqual({
      exitCode: 0,
      stdout: '',
      stderr:
        'flakemetry: no gate verdict — the endpoint is not an http or https address (write it in full, as in https://flakemetry.example.com)\n',
    })
    expect(await runGate({ ...params, failOnError: true })).toMatchObject({ exitCode: 1 })
  })

  it.each([['flaky'], ['quarantine', 'id']])(
    'flakemetry %s fails on a login page',
    async (...line) => {
      answer = NOT_JSON
      const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
      const env = { FLAKEMETRY_ENDPOINT: endpoint, FLAKEMETRY_TOKEN: token }

      await buildProgram(import.meta.dirname, env).parseAsync(line, { from: 'user' })

      expect(process.exitCode).toBe(1)
      expect(stdout).not.toHaveBeenCalled()
      expect(stderr.mock.calls.join('')).toContain('the answer did not come from Flakemetry')
    },
  )
})
