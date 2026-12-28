import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type IngestRunBatch, ingestRunBatchSchema } from '@flakemetry/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { IngestClient } from '../client'
import { TestRunRecorder } from '../recorder'
import { deliverRun, type FlakemetryDeliveryOptions, resolveRunContext } from '../runtime'

const NOW = new Date('2026-12-28T10:00:00.000Z')
const KEY = 'local-00000001'

let directory: string
let bufferDir: string
let server: Server
let endpoint: string
let asked: string[]
let ingested: IngestRunBatch[]
let lines: string[]
let answer: (path: string, response: ServerResponse) => void

const reply =
  (status: number, contentType: string | null, body: string | Uint8Array = '') =>
  (_path: string, response: ServerResponse): void => {
    response.writeHead(status, contentType ? { 'content-type': contentType } : {})
    response.end(body)
  }

const loginPage = reply(200, 'text/html; charset=utf-8', '<html>Sign in</html>')

const redirectTo = (target: typeof loginPage) => (path: string, response: ServerResponse) => {
  if (path === '/login') return target(path, response)
  response.writeHead(302, { location: '/login' })
  response.end()
}

const onlyForTraces =
  (target: typeof loginPage) =>
  (path: string, response: ServerResponse): void => {
    if (path === '/v1/ingest') {
      return reply(
        202,
        'application/json',
        '{"receiptId":"r-1","acceptedExecutions":1}',
      )(path, response)
    }
    target(path, response)
  }

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'flakemetry-unconfirmed-'))
  bufferDir = join(directory, 'buffer')
  asked = []
  ingested = []
  lines = []
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const path = request.url ?? ''
      asked.push(path)
      if (path === '/v1/ingest') {
        ingested.push(ingestRunBatchSchema.parse(JSON.parse(Buffer.concat(chunks).toString())))
      }
      answer(path, response)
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
  rmSync(directory, { recursive: true, force: true })
})

const recorded = (): TestRunRecorder => {
  const recorder = new TestRunRecorder(resolveRunContext({}))
  recorder.startRun(NOW)
  recorder.record({
    filePath: 'login.spec.ts',
    suite: 'auth',
    title: 'logs in',
    status: 'pass',
    startedAt: NOW,
    durationMs: 10,
  })
  recorder.finishRun('passed', NOW)
  return recorder
}

const deliver = (options: FlakemetryDeliveryOptions = {}, key = KEY): Promise<void> =>
  deliverRun(recorded(), key, { endpoint, token: 'fmk_x', ...options }, {}, directory)

const buffered = (): string[] => readdirSync(bufferDir)

const keysInBuffer = (): string[] =>
  buffered().map(
    (name) =>
      (JSON.parse(readFileSync(join(bufferDir, name), 'utf8')) as IngestRunBatch).idempotencyKey,
  )

describe('an answer that does not confirm the run', () => {
  it.each([
    { name: 'a login page', given: loginPage, why: 'status 200, text/html' },
    {
      name: 'a redirect to a login page',
      given: redirectTo(loginPage),
      why: 'status 200, text/html after a redirect',
    },
    {
      name: 'a redirect to an empty page',
      given: redirectTo(reply(200, null)),
      why: 'status 200 after a redirect',
    },
    { name: 'plain text', given: reply(200, 'text/plain', 'ok'), why: 'status 200, text/plain' },
    {
      name: 'an error with the status 200',
      given: reply(200, 'application/json', '{"error":"sign in first"}'),
      why: 'status 200, application/json',
    },
    {
      name: 'json that is not an object',
      given: reply(200, 'application/json', '[]'),
      why: 'status 200, application/json',
    },
  ])('is $name, so the run goes as json', async ({ given, why }) => {
    answer = onlyForTraces(given)

    await deliver({ bufferDir })

    expect(ingested).toMatchObject([{ idempotencyKey: KEY }])
    expect(lines).toEqual([
      `flakemetry: sent as json, because the otlp export failed (the answer did not come from an OTLP endpoint: ${why})\n`,
    ])
  })

  it('keeps the run in the buffer and says so when a proxy answers everything', async () => {
    answer = redirectTo(loginPage)

    await deliver({ bufferDir })

    expect(keysInBuffer()).toEqual([KEY])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(
      /^flakemetry: upload skipped \(.*the answer did not come from an OTLP endpoint: .*, buffered\)\n$/,
    )
  })

  it('leaves a run that was buffered before on disk', async () => {
    answer = reply(503, null)
    const client = new IngestClient({ endpoint, token: 'fmk_x', bufferDir })
    await client.send(recorded().toIngestBatch('local-earlier'))
    const before = buffered()
    expect(before).toHaveLength(1)
    answer = redirectTo(loginPage)

    await deliver({ bufferDir })

    expect(buffered()).toEqual(expect.arrayContaining(before))
    expect(keysInBuffer().sort()).toEqual([KEY, 'local-earlier'])
  })
})

describe('an answer that an OTLP receiver may give', () => {
  it.each([
    { name: 'an empty object', given: reply(200, 'application/json', '{}') },
    {
      name: 'the partial success of the Collector',
      given: reply(200, 'application/json', '{"partialSuccess":{}}'),
    },
    {
      name: 'a partial success with a field we do not know',
      given: reply(200, 'application/json', '{"partialSuccess":null,"requestId":"1"}'),
    },
    { name: 'json with another content type', given: reply(200, 'text/plain', '{}\n') },
    { name: 'no body', given: reply(200, null) },
    { name: 'no body and the status 202', given: reply(202, null) },
    { name: 'no content', given: reply(204, null) },
    {
      name: 'protobuf',
      given: reply(200, 'application/x-protobuf', Uint8Array.from([10, 2, 8, 0])),
    },
    { name: 'no body as protobuf', given: reply(200, 'application/x-protobuf') },
  ])('is $name, and the run is delivered', async ({ given }) => {
    answer = given

    await deliver({ bufferDir })

    expect(lines).toEqual([])
    expect(asked).not.toContain('/v1/ingest')
  })
})

describe('the file of a buffered run', () => {
  const unavailable = reply(400, null)

  it.each([
    'acme/shop-42',
    'acme\\shop:42',
    '../../acme-shop',
    'CON.nightly',
    'a<b>c"d|e?f*g\u0001',
    'тест/запуск/42',
    '測'.repeat(128),
    '-'.repeat(128),
  ])('has a name every system takes for the key %j', async (key) => {
    answer = unavailable

    await deliver({ bufferDir }, key)

    expect(readdirSync(directory)).toEqual(['buffer'])
    expect(keysInBuffer()).toEqual([key])
    expect(buffered()[0]).toMatch(/^[A-Za-z0-9_-]{1,120}\.json$/)
    expect(lines[0]).toContain(', buffered)')
  })

  it('differs for keys that differ only in what the name leaves out', async () => {
    answer = unavailable
    const client = new IngestClient({ endpoint, token: 'fmk_x', bufferDir, now: () => 1 })
    const keys = ['acme/shop-42', 'acme-shop-42', 'acme shop-42', 'ACME-shop-42']

    for (const key of keys) await client.send(recorded().toIngestBatch(key))

    expect(new Set(buffered().map((name) => name.toLowerCase())).size).toBe(keys.length)
    expect(keysInBuffer().sort()).toEqual([...keys].sort())
  })

  it('is sent with its key unchanged, also when an earlier version wrote it', async () => {
    answer = unavailable
    const client = new IngestClient({ endpoint, token: 'fmk_x', bufferDir })
    await client.send(recorded().toIngestBatch('acme/shop-42'))
    writeFileSync(
      join(bufferDir, 'acme-shop-41-1798448403476.json'),
      JSON.stringify(recorded().toIngestBatch('acme-shop-41')),
    )
    ingested = []
    answer = onlyForTraces(loginPage)

    expect(await client.flushBuffered()).toEqual({ flushed: 2, remaining: 0 })
    expect(ingested.map(({ idempotencyKey }) => idempotencyKey).sort()).toEqual([
      'acme-shop-41',
      'acme/shop-42',
    ])
    expect(buffered()).toEqual([])
  })
})
