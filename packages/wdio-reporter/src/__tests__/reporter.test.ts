import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type IngestRunBatch, ingestRunBatchSchema } from '@flakemetry/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FlakemetryWdioReporter from '../index'

type Event = [string, Record<string, unknown>]

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'flakemetry-wdio-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const spec = () => join(root, 'test', 'specs', 'checkout.e2e.ts')

const mochaRun = (): Event[] => {
  const file = spec()
  const at = { file, specs: [`file://${file}`] }
  return [
    [
      'suite:start',
      { ...at, uid: 'suite-0-0', title: 'checkout', parent: '', fullTitle: 'checkout' },
    ],
    ['test:start', { ...at, uid: 'test-00-0', title: 'pays', parent: 'checkout' }],
    [
      'client:beforeCommand',
      { command: 'navigateTo', method: 'POST', endpoint: '/session/:sessionId/url', body: {} },
    ],
    [
      'client:afterCommand',
      {
        command: 'navigateTo',
        method: 'POST',
        endpoint: '/session/:sessionId/url',
        body: {},
        result: { value: null },
      },
    ],
    ['test:pass', { ...at, uid: 'test-00-0', title: 'pays', parent: 'checkout', duration: 12 }],
    ['test:end', { ...at, uid: 'test-00-0', title: 'pays', parent: 'checkout', duration: 12 }],
    ['test:start', { ...at, uid: 'test-00-1', title: 'refunds', parent: 'checkout' }],
    [
      'test:fail',
      {
        ...at,
        uid: 'test-00-1',
        title: 'refunds',
        parent: 'checkout',
        error: {
          name: 'Error',
          message:
            'Expect $(`#total`) to have text\n\nExpected: "sentinel-wdio-unit"\nReceived: "0"',
          stack: 'Error: Expect\n    at Context.<anonymous> (checkout.e2e.ts:9:5)',
        },
      },
    ],
    ['test:end', { ...at, uid: 'test-00-1', title: 'refunds', parent: 'checkout' }],
    ['test:start', { ...at, uid: 'test-00-2', title: 'applies a coupon', parent: 'checkout' }],
    [
      'test:retry',
      {
        ...at,
        uid: 'test-00-2',
        title: 'applies a coupon',
        parent: 'checkout',
        error: { message: 'first attempt fails' },
      },
    ],
    ['test:start', { ...at, uid: 'test-00-3', title: 'applies a coupon', parent: 'checkout' }],
    [
      'test:pass',
      { ...at, uid: 'test-00-3', title: 'applies a coupon', parent: 'checkout', duration: 4 },
    ],
    [
      'test:end',
      { ...at, uid: 'test-00-3', title: 'applies a coupon', parent: 'checkout', duration: 4 },
    ],
    [
      'suite:end',
      { ...at, uid: 'suite-0-0', title: 'checkout', parent: '', fullTitle: 'checkout' },
    ],
  ]
}

interface WorkerOptions {
  cid?: string
  capabilities?: Record<string, unknown>
  config?: Record<string, unknown>
  env?: Record<string, string | undefined>
  options?: ConstructorParameters<typeof FlakemetryWdioReporter>[0]
  events?: Event[]
  failures?: number
  before?: (reporter: FlakemetryWdioReporter) => void
}

const runWorker = async ({
  cid = '0-0',
  capabilities = { browserName: 'chrome' },
  config = {},
  env = {},
  options = {},
  events = mochaRun(),
  failures = 1,
  before,
}: WorkerOptions = {}): Promise<FlakemetryWdioReporter> => {
  const reporter = new FlakemetryWdioReporter({
    outputFile: join(root, 'results.json'),
    ...options,
  })
  Object.assign(reporter as unknown as Record<string, unknown>, {
    env: { FLAKEMETRY_PROJECT: 'demo/wdio', FLAKEMETRY_COMMIT_SHA: 'abc1234', ...env },
  })
  reporter.emit('runner:start', {
    cid,
    specs: [`file://${spec()}`],
    config: { rootDir: root, capabilities, ...config },
    capabilities: { ...capabilities, sessionId: 'session' },
    isMultiremote: false,
    retry: 1,
  })
  for (const [event, payload] of events) reporter.emit(event, { cid, ...payload })
  before?.(reporter)
  reporter.emit('runner:end', { failures, cid, retries: 0 })
  await vi.waitUntil(() => reporter.isSynchronised, { timeout: 5_000 })
  return reporter
}

const batchOf = (cid = '0-0'): IngestRunBatch =>
  ingestRunBatchSchema.parse(JSON.parse(readFileSync(join(root, `results-${cid}.json`), 'utf8')))

describe('a worker delivers through the events the runner sends', () => {
  it('records every attempt, its error, its commands and where the test lives', async () => {
    await runWorker()
    const batch = batchOf()

    expect(batch.run.status).toBe('failed')
    expect(
      batch.executions.map((execution) => ({
        title: execution.title,
        status: execution.status,
        attempt: execution.attempt,
        retryOfIndex: execution.retryOfIndex ?? null,
      })),
    ).toEqual([
      { title: 'pays', status: 'pass', attempt: 1, retryOfIndex: null },
      { title: 'refunds', status: 'fail', attempt: 1, retryOfIndex: null },
      { title: 'applies a coupon', status: 'fail', attempt: 1, retryOfIndex: null },
      { title: 'applies a coupon', status: 'flaky', attempt: 2, retryOfIndex: 2 },
    ])
    expect(batch.executions[0]).toMatchObject({
      filePath: 'test/specs/checkout.e2e.ts',
      suite: 'checkout',
      spans: [
        {
          name: 'navigateTo',
          kind: 'browser',
          status: 'ok',
          parentSpanId: batch.executions[0]?.spanId,
        },
      ],
    })
    expect(batch.executions[1]?.error?.message).toBe(
      'Expect $(`#total`) to have text\n\nExpected: "sentinel-wdio-unit"\nReceived: "0"',
    )
  })

  it('keeps the batch of a spec file that WebdriverIO runs again under the same worker id', async () => {
    const hookFailure: Event[] = [
      [
        'suite:start',
        {
          file: spec(),
          specs: [`file://${spec()}`],
          uid: 'suite-0-0',
          title: 'checkout',
          parent: '',
          fullTitle: 'checkout',
        },
      ],
      [
        'hook:start',
        {
          file: spec(),
          specs: [`file://${spec()}`],
          uid: 'hook-0-0',
          title: '"before all" hook for checkout',
          parent: 'checkout',
          hookSuiteUid: 'suite-0-0',
        },
      ],
      [
        'hook:end',
        {
          file: spec(),
          specs: [`file://${spec()}`],
          uid: 'hook-0-0',
          title: '"before all" hook for checkout',
          parent: 'checkout',
          hookSuiteUid: 'suite-0-0',
          error: { message: 'the session did not start' },
        },
      ],
      [
        'suite:end',
        {
          file: spec(),
          specs: [`file://${spec()}`],
          uid: 'suite-0-0',
          title: 'checkout',
          parent: '',
          fullTitle: 'checkout',
        },
      ],
    ]
    await runWorker({ events: hookFailure })
    await runWorker()

    const first = batchOf()
    const retried = ingestRunBatchSchema.parse(
      JSON.parse(readFileSync(join(root, 'results-0-0-retry1.json'), 'utf8')),
    )
    expect(first.executions.map((execution) => [execution.title, execution.status])).toEqual([
      ['"before all" hook for checkout', 'fail'],
    ])
    expect(retried.executions).toHaveLength(4)
  })

  it('sends nothing for a worker whose spec ran no tests', async () => {
    await runWorker({ events: [], failures: 0 })
    expect(existsSync(join(root, 'results-0-0.json'))).toBe(false)
  })
})

describe('a dry run of Mocha', () => {
  const config = { mochaOpts: { dryRun: true } }

  it('sends nothing, because no test ran', async () => {
    const events = mochaRun().filter(([event]) => event !== 'test:fail' && event !== 'test:retry')
    await runWorker({ config, events, failures: 0 })
    expect(existsSync(join(root, 'results-0-0.json'))).toBe(false)
  })

  it('still says that a spec file did not load', async () => {
    await runWorker({ config, events: [], failures: 1 })
    expect(batchOf().run.status).toBe('failed')
  })
})

describe('the verdict WebdriverIO gives', () => {
  const withoutTheFailedTest = (): Event[] =>
    mochaRun().filter(([, { uid }]) => uid !== 'test-00-1')

  const failuresOf = ({ executions }: IngestRunBatch) =>
    executions
      .filter(({ status }) => status === 'fail')
      .map(({ filePath, title, error }) => [filePath, title, error?.message])

  it('is passed when a test passed on a retry', async () => {
    await runWorker({ events: withoutTheFailedTest(), failures: 0 })

    expect(batchOf().run.status).toBe('passed')
  })

  it('is failed for a spec file that did not load, and the run says where to look', async () => {
    await runWorker({ events: [], failures: 1 })

    expect(batchOf().run.status).toBe('failed')
    expect(failuresOf(batchOf())).toEqual([
      [
        'test/specs/checkout.e2e.ts',
        '(error outside the tests)',
        expect.stringContaining('The output of the worker says why'),
      ],
    ])
  })

  it('is failed for a failure no test explains, next to the tests that passed', async () => {
    await runWorker({ events: withoutTheFailedTest(), failures: 1 })

    const batch = batchOf()
    expect(batch.run.status).toBe('failed')
    expect(batch.executions.at(-1)).toMatchObject({
      title: '(error outside the tests)',
      status: 'fail',
    })
  })

  it('adds no failure when a test already explains it', async () => {
    await runWorker()

    expect(batchOf().executions.map(({ title }) => title)).not.toContain(
      '(error outside the tests)',
    )
  })
})

describe('several workers of one CI run', () => {
  const ci = {
    GITHUB_ACTIONS: 'true',
    GITHUB_RUN_ID: '4242',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_SHA: 'abc1234def',
    GITHUB_REF_NAME: 'main',
    GITHUB_EVENT_NAME: 'push',
    FLAKEMETRY_SHARD_INDEX: '1',
    FLAKEMETRY_SHARD_TOTAL: '2',
  }

  it('write separate files under separate keys, even with the same results', async () => {
    await runWorker({ cid: '0-0', env: ci })
    await runWorker({ cid: '1-0', env: ci })

    const [first, second] = [batchOf('0-0'), batchOf('1-0')]
    expect(first.idempotencyKey).toMatch(/^github_actions-4242-1-shard1-w0-0-[0-9a-f]{12}$/)
    expect(second.idempotencyKey).toMatch(/^github_actions-4242-1-shard1-w1-0-[0-9a-f]{12}$/)
    expect(first.executions).toHaveLength(4)
    expect(second.executions).toHaveLength(4)
  })
})

describe('the variant of each capability', () => {
  const writeConfig = (capabilities: unknown[]): string => {
    const file = join(root, `wdio.${randomUUID()}.conf.mjs`)
    writeFileSync(file, `export const config = { capabilities: ${JSON.stringify(capabilities)} }\n`)
    return file
  }

  it('names the capability when the config runs several', async () => {
    const configPath = writeConfig([{ browserName: 'chrome' }, { browserName: 'firefox' }])
    await runWorker({
      cid: '1-0',
      capabilities: { browserName: 'firefox' },
      config: { 'config-path': configPath },
    })

    expect(
      new Set(batchOf('1-0').executions.map((execution) => execution.params?.variant)),
    ).toEqual(new Set(['firefox']))
  })

  it('adds none when the config runs one, so existing identities stay', async () => {
    const configPath = writeConfig([{ browserName: 'chrome' }])
    await runWorker({ config: { 'config-path': configPath } })

    expect(batchOf().executions.every((execution) => execution.params == null)).toBe(true)
  })

  it('keeps FLAKEMETRY_VARIANT in front, as the SDK does for every reporter', async () => {
    const configPath = writeConfig([{ browserName: 'chrome' }, { browserName: 'firefox' }])
    await runWorker({
      cid: '1-0',
      capabilities: { browserName: 'firefox' },
      config: { 'config-path': configPath },
      env: { FLAKEMETRY_VARIANT: 'nightly' },
    })

    const batch = batchOf('1-0')
    expect(batch.resource.variant).toBe('nightly')
    expect(batch.executions[0]?.params).toEqual({ variant: 'nightly/firefox' })
  })
})

describe('delivery', () => {
  let server: Server | undefined

  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    server = undefined
  })

  const capture = async (delayMs: number) => {
    const received: { key: string | undefined; batch: IngestRunBatch; answered: boolean }[] = []
    server = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk: Buffer) => (body += chunk.toString()))
      request.on('end', () => {
        if (request.url === '/v1/ingest') {
          const batch = ingestRunBatchSchema.parse(JSON.parse(body))
          received.push({
            key: request.headers['idempotency-key'] as string | undefined,
            batch,
            answered: false,
          })
        }
        setTimeout(() => {
          for (const entry of received) entry.answered = true
          response.writeHead(202, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ receiptId: 'r-1', acceptedExecutions: 4 }))
        }, delayMs)
      })
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()))
    const { port } = server.address() as AddressInfo
    return { endpoint: `http://127.0.0.1:${port}`, received }
  }

  it('holds the worker until the batch is uploaded', async () => {
    const { endpoint, received } = await capture(300)
    let heldWhileUploading: boolean | undefined
    const reporter = await runWorker({
      options: { endpoint, token: 'fmk_test', transport: 'json' },
      before: (current) => {
        queueMicrotask(() => {
          heldWhileUploading = !current.isSynchronised
        })
      },
    })

    expect(heldWhileUploading).toBe(true)
    expect(reporter.isSynchronised).toBe(true)
    expect(received).toHaveLength(1)
    expect(received[0]?.answered).toBe(true)
    expect(received[0]?.key).toBe(received[0]?.batch.idempotencyKey)
    expect(received[0]?.batch.executions).toHaveLength(4)
  })

  it('never fails the run when the endpoint is down, and still writes the file', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      const reporter = await runWorker({
        options: { endpoint: 'http://127.0.0.1:9', token: 'fmk_test', transport: 'json' },
      })
      expect(reporter.isSynchronised).toBe(true)
      expect(batchOf().executions).toHaveLength(4)
      expect(stderr.mock.calls.some(([line]) => String(line).includes('upload skipped'))).toBe(true)
    } finally {
      stderr.mockRestore()
    }
  })

  it('never throws out of an event it cannot read', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      const reporter = new FlakemetryWdioReporter({})
      expect(() => reporter.onTestStart(null as never)).not.toThrow()
      expect(stderr).toHaveBeenCalled()
    } finally {
      stderr.mockRestore()
    }
  })
})
