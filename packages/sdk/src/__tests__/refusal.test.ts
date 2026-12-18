import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { IngestClient } from '../client'
import { TestRunRecorder } from '../recorder'
import { deliverRun, type FlakemetryDeliveryOptions, resolveRunContext } from '../runtime'

const NOW = new Date('2026-12-17T10:00:00.000Z')
const KEY = 'local-00000001'
const TOKEN = `fmk_${'0123456789abcdef'.repeat(3)}`
const MEGABYTE = 1024 * 1024

type Refuse = (response: ServerResponse) => void

const json = (status: number, body: unknown): Refuse => {
  return (response) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(typeof body === 'string' ? body : JSON.stringify(body))
  }
}

let directory: string
let server: Server
let endpoint: string
let refuse: Record<string, Refuse>
let openAnswers: number
let lines: string[]

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'flakemetry-refusal-'))
  refuse = {}
  openAnswers = 0
  lines = []
  server = createServer((request, response) => {
    openAnswers += 1
    response.on('close', () => (openAnswers -= 1))
    request.resume().on('end', () => {
      const path = Object.keys(refuse).find((known) => known === request.url) ?? '*'
      const refused = refuse[path]
      if (refused) return refused(response)
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end('{"receiptId":"r-1","acceptedExecutions":1}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  vi.spyOn(process.stderr, 'write').mockImplementation((line) => {
    lines.push(String(line))
    return true
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

const recorder = (artifact = false): TestRunRecorder => {
  const recorded = new TestRunRecorder(resolveRunContext({}))
  recorded.startRun(NOW)
  recorded.record({
    filePath: 'login.spec.ts',
    suite: 'auth',
    title: 'logs in',
    status: 'pass',
    startedAt: NOW,
    durationMs: 10,
    ...(artifact
      ? { artifacts: [{ name: 'shot', contentType: 'image/png', path: 'shot.png' }] }
      : {}),
  })
  recorded.finishRun('passed', NOW)
  return recorded
}

const send = (options: FlakemetryDeliveryOptions, run = recorder()) =>
  deliverRun(run, KEY, { endpoint, token: TOKEN, ...options }, {}, directory)

const deliver = async (
  options: FlakemetryDeliveryOptions = { transport: 'json' },
  run = recorder(),
): Promise<string> => {
  await send(options, run)
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatch(/^flakemetry: [^\n\r]+\n$/)
  return lines[0]!.slice('flakemetry: '.length, -1)
}

const ISSUE = { path: 'executions.0.durationMs', message: 'a duration can be at most 24 days' }

describe('the line about a refused upload', () => {
  it.each([
    {
      answer: 'the error and the first issue',
      refused: json(400, { error: 'invalid_payload', issues: [ISSUE, ISSUE, ISSUE] }),
      says: 'status 400: invalid_payload: executions.0.durationMs: a duration can be at most 24 days, and 2 more',
    },
    {
      answer: 'the only issue',
      refused: json(400, { error: 'invalid_payload', issues: [ISSUE] }),
      says: 'status 400: invalid_payload: executions.0.durationMs: a duration can be at most 24 days',
    },
    {
      answer: 'the error and the message',
      refused: json(401, { error: 'unauthorized', message: 'missing or invalid token' }),
      says: 'status 401: unauthorized: missing or invalid token',
    },
    {
      answer: 'a message of several lines in one',
      refused: json(500, {
        error: 'oops',
        message: '\nfirst\r\n\tsecond\u0007\u0000and\u001b[31m red\u001b[0m',
      }),
      says: 'status 500: oops: first second and red',
    },
  ])('has $answer', async ({ refused, says }) => {
    refuse['*'] = refused

    expect(await deliver()).toBe(`upload skipped (${says})`)
  })

  it('has the reason over both transports', async () => {
    const errorMessage = 'test.case span ab: durationMs: too long'
    refuse['/v1/traces'] = json(400, { partialSuccess: { rejectedSpans: '0', errorMessage } })
    refuse['/v1/ingest'] = json(400, { error: 'invalid_payload', issues: [ISSUE] })

    expect(await deliver({})).toBe(
      'upload skipped (status 400: invalid_payload: executions.0.durationMs: ' +
        `a duration can be at most 24 days, over otlp: status 400: ${errorMessage})`,
    )
  })

  it('has the reason the trace was refused when the run went as json', async () => {
    const errorMessage = 'run resource: prNumber: too large'
    refuse['/v1/traces'] = json(400, { partialSuccess: { errorMessage } })

    expect(await deliver({})).toBe(
      `sent as json, because the otlp export failed (status 400: ${errorMessage})`,
    )
  })

  it('says how much of a run the server did not take, and why', async () => {
    const errorMessage = 'the trace has more than 100000 spans'
    refuse['/v1/traces'] = json(200, { partialSuccess: { rejectedSpans: '12', errorMessage } })

    expect(await deliver({})).toBe(`the server did not take 12 spans of the run: ${errorMessage}`)
  })

  it.each([
    ['nothing', {}],
    ['an empty part', { partialSuccess: {} }],
    ['a warning about no span', { partialSuccess: { rejectedSpans: '0', errorMessage: 'old' } }],
    ['something else than json', 'ok'],
  ])('is not there when the server took the run and answered with %s', async (_, body) => {
    refuse['/v1/traces'] = json(200, body)

    await send({})

    expect(lines).toEqual([])
  })

  it('is cut to fit', async () => {
    refuse['*'] = json(400, { error: 'invalid_payload', message: 'x'.repeat(5000) })

    const line = await deliver()
    expect(line).toMatch(/^upload skipped \(status 400: invalid_payload: x+\)$/)
    expect(line.length).toBeLessThan(330)
  })

  it.each([
    { what: 'the page of a proxy', body: '<html><body>502 Bad Gateway\n</body></html>' },
    { what: 'nothing', body: '' },
    { what: 'half of a JSON object', body: '{"error":"invalid' },
    { what: 'a JSON list', body: '[1]' },
    { what: 'null', body: 'null' },
    { what: 'a JSON string', body: '"no"' },
    { what: 'other types', body: '{"error":{"a":1},"message":7,"issues":{"0":1}}' },
    { what: 'a list of nothing', body: '{"issues":[null]}' },
  ])('has only the status when the body is $what', async ({ body }) => {
    refuse['*'] = json(502, body)

    expect(await deliver()).toBe('upload skipped (status 502)')
  })

  it('has only the status when the body is huge, and stops reading it', async () => {
    let sent = 0
    refuse['*'] = (response) => {
      response.writeHead(400, { 'content-type': 'application/json' })
      const chunk = 'x'.repeat(MEGABYTE / 4)
      const write = (): void => {
        if (response.destroyed || sent > 400 * MEGABYTE) return
        sent += chunk.length
        response.write(chunk, () => setImmediate(write))
      }
      response.write('{"error":"')
      write()
    }

    expect(await deliver()).toBe('upload skipped (status 400)')
    expect(sent).toBeLessThan(100 * MEGABYTE)
    await vi.waitFor(() => expect(openAnswers).toBe(0))
  })

  it('has only the status when the body never ends, and does not wait for it', async () => {
    refuse['*'] = (response) => {
      response.writeHead(400, { 'content-type': 'application/json' })
      const timer = setInterval(() => response.write(' '), 20)
      response.on('close', () => clearInterval(timer))
    }

    const startedAt = performance.now()
    expect(await deliver()).toBe('upload skipped (status 400)')
    expect(performance.now() - startedAt).toBeLessThan(10_000)
    await vi.waitFor(() => expect(openAnswers).toBe(0))
  })

  it('has only the status when the connection breaks in the middle of the body', async () => {
    refuse['*'] = (response) => {
      response.writeHead(400, { 'content-length': '500' })
      response.write('{"error":"inv', () => response.destroy())
    }

    expect(await deliver()).toBe('upload skipped (status 400)')
  })

  it('has the reason the artifacts were refused', async () => {
    writeFileSync(join(directory, 'shot.png'), 'pixels')
    refuse['/v1/artifacts/presign'] = json(501, { error: 'artifacts_disabled' })

    expect(await deliver({ transport: 'json' }, recorder(true))).toBe(
      'artifact upload skipped (presign failed with status 501: artifacts_disabled)',
    )
  })

  it('does not wait for the body of a storage that refused an artifact', async () => {
    writeFileSync(join(directory, 'shot.png'), 'pixels')
    const uploadUrl = `${endpoint}/bucket/shot.png`
    const item = { executionIndex: 0, name: 'shot', key: 'shot.png', uploadUrl }
    refuse['/v1/artifacts/presign'] = json(200, { items: [item] })
    refuse['/bucket/shot.png'] = (response) => {
      response.writeHead(403)
      const timer = setInterval(() => response.write(' '), 20)
      response.on('close', () => clearInterval(timer))
    }

    const startedAt = performance.now()
    await deliverRun(
      recorder(true),
      KEY,
      { endpoint, token: TOKEN, transport: 'json' },
      {},
      directory,
    )
    expect(performance.now() - startedAt).toBeLessThan(10_000)
    await vi.waitFor(() => expect(openAnswers).toBe(0))
  }, 20_000)

  it('has the reason CODEOWNERS was refused', async () => {
    writeFileSync(join(directory, 'CODEOWNERS'), '* @acme/web')
    refuse['/v1/codeowners'] = json(400, { error: 'invalid_payload', issues: [ISSUE] })

    expect(await deliver()).toMatch(
      /^CODEOWNERS sync skipped \(the server did not accept it: status 400: invalid_payload: exec/,
    )
  })

  it('has the reason the notification routing was refused', async () => {
    writeFileSync(join(directory, 'flakemetry.yml'), 'notifications:\n  channels: []\n')
    refuse['/v1/notifications/routing'] = json(403, { error: 'insufficient_scope' })

    expect(await deliver()).toBe(
      'notification routing sync skipped (the server did not accept it: status 403: insufficient_scope)',
    )
  })
})

describe('the token of the project', () => {
  it.each([
    { where: 'a message', answer: { message: `no project for Bearer ${TOKEN}` } },
    { where: 'an error', answer: { error: TOKEN } },
    { where: 'an issue', answer: { issues: [{ path: TOKEN, message: `${TOKEN} is wrong` }] } },
    { where: 'a trace', answer: { partialSuccess: { errorMessage: `token ${TOKEN}` } } },
    { where: 'a part of it', answer: { message: `token ${TOKEN.slice(0, 20)}...` } },
    { where: 'the place the line is cut', answer: { message: `${'x'.repeat(270)} ${TOKEN}` } },
  ])('is not printed when the server repeats it in $where', async ({ answer }) => {
    refuse['*'] = json(401, answer)

    const line = await deliver({})
    expect(line).toContain('***')
    expect(line).not.toContain(TOKEN.slice(0, 8))
  })

  it('is not printed with the reason a part of the run was refused', async () => {
    const errorMessage = `bad ${TOKEN}`
    refuse['/v1/traces'] = json(200, { partialSuccess: { rejectedSpans: '1', errorMessage } })

    const line = await deliver({})

    expect(line).toContain('the server did not take 1 span of the run: bad ')
    expect(line).not.toContain(TOKEN)
  })

  it('is not printed when it is not one of ours', async () => {
    refuse['*'] = json(401, { message: 'unknown token my-own-secret' })

    expect(await deliver({ transport: 'json', token: 'my-own-secret' })).toBe(
      'upload skipped (status 401: unknown token ***)',
    )
  })

  it('is not printed in part when the line is cut inside it', async () => {
    refuse['*'] = json(401, { message: `${'x'.repeat(280)} my-own-secret` })

    const line = await deliver({ transport: 'json', token: 'my-own-secret' })
    expect(line).toContain('***')
    expect(line).not.toContain('my')
  })

  it.each(['json', 'otlp'] as const)(
    'is not printed when it cannot be a header, over %s',
    async (transport) => {
      writeFileSync(join(directory, 'shot.png'), 'pixels')
      writeFileSync(join(directory, 'CODEOWNERS'), '* @acme/web')
      const token = 'my-own\nsecret'

      await deliverRun(recorder(true), KEY, { endpoint, token, transport }, {}, directory)

      expect(lines).toHaveLength(3)
      for (const line of lines) {
        expect(line).toContain('***')
        expect(line).not.toMatch(/my-own|secret/)
      }
    },
  )

  it('is not in the result of a client either', async () => {
    refuse['*'] = json(400, { error: `bad ${TOKEN}` })

    expect(
      await new IngestClient({ endpoint, token: TOKEN }).send(recorder().toIngestBatch(KEY)),
    ).toEqual({ ok: false, status: 400, error: 'status 400: bad ***', buffered: false })
  })
})
