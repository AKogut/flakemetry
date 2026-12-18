import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ArtifactRef } from '@flakemetry/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { uploadArtifacts } from '../artifacts'
import { IngestClient } from '../client'
import { exportRunOverOtlp } from '../exporter'
import { TestRunRecorder } from '../recorder'
import { Requests } from '../requests'
import { deliverRun, type FlakemetryDeliveryOptions, resolveRunContext } from '../runtime'

const NOW = new Date('2026-12-17T10:00:00.000Z')
const KEY = 'local-00000001'
const SLACK_MS = 400
const ENOUGH_TO_CONNECT_MS = 1000

type Behaviour = (response: ServerResponse, answer: () => void) => void

const never: Behaviour = () => undefined
const after =
  (ms: number): Behaviour =>
  (_response, answer) =>
    void setTimeout(answer, ms)
const drip: Behaviour = (response) => {
  response.writeHead(200, { 'content-type': 'application/json' })
  const timer = setInterval(() => response.write(' '), 20)
  response.on('close', () => clearInterval(timer))
}

let directory: string
let server: Server
let storage: Server
let endpoint: string
let asked: string[]
let stored: number
let api: (path: string) => Behaviour | null
let bucket: Behaviour | null
let lines: string[]

const listen = async (target: Server): Promise<string> => {
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(target.address() as AddressInfo).port}`
}

const close = (target: Server): Promise<void> => {
  target.closeAllConnections()
  return new Promise((resolve) => target.close(() => resolve()))
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'flakemetry-time-'))
  asked = []
  stored = 0
  lines = []
  api = () => null
  bucket = null

  storage = createServer((request, response) => {
    request.resume().on('end', () => {
      const answer = () => {
        stored += 1
        response.end()
      }
      if (bucket) bucket(response, answer)
      else answer()
    })
  })
  const bucketUrl = await listen(storage)

  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const path = request.url ?? ''
      asked.push(path)
      const answer = () => {
        response.writeHead(200, { 'content-type': 'application/json' })
        if (path === '/v1/ingest') {
          return response.end('{"receiptId":"r-1","acceptedExecutions":1}')
        }
        if (!path.endsWith('/presign')) return response.end('{}')
        const { artifacts } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          artifacts: { executionIndex: number; name: string }[]
        }
        const items = artifacts.map(({ executionIndex, name }) => ({
          executionIndex,
          name,
          key: `key/${name}`,
          uploadUrl: `${bucketUrl}/${name}`,
        }))
        return response.end(JSON.stringify({ items }))
      }
      const behaviour = api(path)
      if (behaviour) behaviour(response, answer)
      else answer()
    })
  })
  endpoint = await listen(server)
  vi.spyOn(process.stderr, 'write').mockImplementation((line) => {
    lines.push(String(line))
    return true
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all([close(server), close(storage)])
})

const artifactsOf = (count: number): ArtifactRef[] =>
  Array.from({ length: count }, (_, index) => {
    const path = `shot-${index}.png`
    writeFileSync(join(directory, path), 'pixels')
    return { name: path, contentType: 'image/png', path }
  })

const recorderOf = (artifacts: ArtifactRef[] = []): TestRunRecorder => {
  const recorder = new TestRunRecorder(resolveRunContext({}))
  recorder.startRun(NOW)
  recorder.record({
    filePath: 'login.spec.ts',
    suite: 'auth',
    title: 'logs in',
    status: 'pass',
    startedAt: NOW,
    durationMs: 10,
    artifacts,
  })
  recorder.finishRun('passed', NOW)
  return recorder
}

const timed = async (work: () => Promise<unknown>): Promise<number> => {
  const startedAt = performance.now()
  await work()
  return performance.now() - startedAt
}

const deliver = (
  recorder: TestRunRecorder,
  options: FlakemetryDeliveryOptions = {},
  env: Record<string, string> = {},
): Promise<number> =>
  timed(() => deliverRun(recorder, KEY, { endpoint, token: 'fmk_x', ...options }, env, directory))

const withProjectConfig = (): void => {
  writeFileSync(join(directory, 'CODEOWNERS'), '* @acme/web')
  writeFileSync(
    join(directory, 'flakemetry.yml'),
    'notifications:\n  channels:\n    - kind: slack\n      target: https://hooks.slack.test/x\n',
  )
}

const withBufferedRun = async (): Promise<string> => {
  const bufferDir = join(directory, 'buffer')
  mkdirSync(bufferDir)
  const batch = recorderOf().toIngestBatch('local-earlier-1')
  writeFileSync(join(bufferDir, 'earlier.json'), JSON.stringify(batch))
  return bufferDir
}

describe('a server that accepts and never answers', () => {
  it.each(['otlp', 'json'] as const)(
    'is asked once over %s and given up after the timeout',
    async (transport) => {
      api = () => never

      const took = await deliver(recorderOf(), { transport, timeoutMs: ENOUGH_TO_CONNECT_MS })

      expect(took).toBeGreaterThan(ENOUGH_TO_CONNECT_MS - 10)
      expect(took).toBeLessThan(ENOUGH_TO_CONNECT_MS + SLACK_MS)
      expect(asked).toHaveLength(1)
      expect(lines).toEqual([`flakemetry: upload skipped (no answer from ${endpoint} in 1 s)\n`])
    },
  )

  it('costs two timeouts whatever there was to send, and one line, and the run is buffered', async () => {
    api = () => never
    withProjectConfig()
    const bufferDir = await withBufferedRun()

    const took = await deliver(recorderOf(artifactsOf(3)), {
      bufferDir,
      timeoutMs: ENOUGH_TO_CONNECT_MS,
    })

    expect(took).toBeLessThan(2 * ENOUGH_TO_CONNECT_MS + SLACK_MS)
    expect(asked).toEqual(['/v1/artifacts/presign', '/v1/traces'])
    expect(lines).toEqual([
      `flakemetry: upload skipped (no answer from ${endpoint} in 1 s, buffered, also not sent: ` +
        '3 artifact(s), CODEOWNERS, notification routing, 1 buffered run(s))\n',
    ])
    expect(readdirSync(bufferDir)).toHaveLength(2)
  })

  it('does not go over the budget when the timeout is longer', async () => {
    api = () => never
    withProjectConfig()
    const bufferDir = join(directory, 'buffer')

    const took = await deliver(recorderOf(artifactsOf(3)), { bufferDir, budgetMs: 400 })

    expect(took).toBeLessThan(400 + SLACK_MS)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/upload skipped \(the delivery budget of 0\.4 s is spent, buffered, /)
    expect(readdirSync(bufferDir)).toHaveLength(1)
  })

  it.each(['otlp', 'json'] as const)(
    'is given up over %s when it starts an answer and never ends it',
    async (transport) => {
      api = () => drip

      const took = await deliver(recorderOf(), { transport, timeoutMs: 200 })

      expect(took).toBeLessThan(200 + SLACK_MS)
      expect(lines[0]).toMatch(/upload skipped \(no answer from /)
    },
  )
})

describe('a server that is slow and works', () => {
  it('gets everything when each answer is within the timeout', async () => {
    api = () => after(60)
    bucket = after(60)
    withProjectConfig()
    const bufferDir = await withBufferedRun()

    await deliver(recorderOf(artifactsOf(3)), { bufferDir, timeoutMs: 1000, budgetMs: 10_000 })

    expect(stored).toBe(3)
    expect(asked).toEqual([
      '/v1/artifacts/presign',
      '/v1/codeowners',
      '/v1/notifications/routing',
      '/v1/traces',
      '/v1/traces',
    ])
    expect(lines.join('')).not.toMatch(/skipped|not sent/)
    expect(readdirSync(bufferDir)).toHaveLength(0)
  })

  it('gets the run when the artifacts take half of the budget', async () => {
    bucket = after(400)
    withProjectConfig()

    const took = await deliver(recorderOf(artifactsOf(50)), { budgetMs: 2400 })

    expect(took).toBeLessThan(2400 + SLACK_MS)
    expect(stored).toBeGreaterThan(0)
    expect(asked).toEqual(['/v1/artifacts/presign', '/v1/traces'])
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/uploaded \d artifact\(s\)/)
    expect(lines[1]).toMatch(
      /^flakemetry: 4\d artifact\(s\), CODEOWNERS, notification routing not sent \(half of the delivery budget of 2\.4 s is spent\)\n$/,
    )
  })

  it('gets the rest when only the storage does not answer', async () => {
    bucket = never
    withProjectConfig()

    await deliver(recorderOf(artifactsOf(3)), { timeoutMs: ENOUGH_TO_CONNECT_MS })

    expect(asked).toEqual([
      '/v1/artifacts/presign',
      '/v1/codeowners',
      '/v1/notifications/routing',
      '/v1/traces',
    ])
    expect(lines.at(-1)).toMatch(/^flakemetry: 3 artifact\(s\) not sent \(no answer from .+\)\n$/)
  })
})

describe('the limits a reporter is given', () => {
  it.each([
    { name: 'the variables', options: {}, env: { FLAKEMETRY_REQUEST_TIMEOUT_MS: '150' } },
    {
      name: 'the options first',
      options: { timeoutMs: 150 },
      env: { FLAKEMETRY_REQUEST_TIMEOUT_MS: '9000' },
    },
  ])('are read from $name', async ({ options, env }) => {
    api = () => never

    const took = await deliver(recorderOf(), options, env)

    expect(took).toBeLessThan(150 + SLACK_MS)
    expect(lines[0]).toContain('in 0.15 s')
  })

  it('include the budget', async () => {
    api = () => never

    await deliver(recorderOf(), {}, { FLAKEMETRY_DELIVERY_BUDGET_MS: '150' })

    expect(lines[0]).toContain('the delivery budget of 0.15 s is spent')
  })

  it.each(['0', '-5', 'soon', ''])('fall back to the defaults for %j', async (value) => {
    api = () => after(50)

    await deliver(
      recorderOf(),
      {},
      { FLAKEMETRY_REQUEST_TIMEOUT_MS: value, FLAKEMETRY_DELIVERY_BUDGET_MS: value },
    )

    expect(asked).toEqual(['/v1/traces'])
    expect(lines).toEqual([])
  })
})

describe('the parts of the SDK used on their own', () => {
  const batch = () => recorderOf().toIngestBatch(KEY)

  it('time out a client, and ask again on the next send', async () => {
    api = () => never
    const client = new IngestClient({ endpoint, token: 'fmk_x', timeoutMs: 150 })

    const failed = await client.send(batch())
    api = () => null
    const sent = await client.send(batch())

    expect(failed).toMatchObject({ ok: false, error: expect.stringMatching(/no answer from/) })
    expect(sent.ok).toBe(true)
  })

  it('time out an export', async () => {
    api = () => never

    await expect(
      exportRunOverOtlp(recorderOf(), KEY, { endpoint, token: 'fmk_x', timeoutMillis: 150 }),
    ).rejects.toThrow(/no answer from .+ in 0\.15 s/)
  })

  it('count what an upload of artifacts left behind', async () => {
    bucket = never
    const executions = [{ artifacts: artifactsOf(2) }]
    const params = { endpoint, token: 'fmk_x', idempotencyKey: KEY, rootDir: directory }

    const result = await uploadArtifacts({ ...params, executions, timeoutMs: 150 })

    expect(result).toMatchObject({ uploaded: 0, skipped: 2 })
    expect(result.outOfTime).toMatch(/no answer from/)
  })

  it('give a large body a second more for each megabyte', async () => {
    api = () => never
    const requests = new Requests({ timeoutMs: 100 })
    const body = 'x'.repeat(1024 * 1024)

    const took = await timed(() =>
      requests
        .send(`${endpoint}/large`, { method: 'POST', body }, () => null)
        .catch((error: unknown) => expect(String(error)).toContain('in 1.1 s')),
    )

    expect(took).toBeGreaterThan(1050)
  })
})
