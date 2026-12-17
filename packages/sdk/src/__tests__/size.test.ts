import { mkdtempSync, readdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

import {
  assembleOtlpRun,
  declaredSpanCount,
  groupOtlpSpansByTrace,
  type IngestRunBatch,
  ingestRunBatchSchema,
  MAX_REQUEST_BYTES,
  type OtlpTraceGroup,
  otlpTraceRequestSchema,
} from '@flakemetry/contracts'
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { IngestClient } from '../client'
import { exportRunOverOtlp } from '../exporter'
import { type RecordedStep, type RecordedTest, TestRunRecorder } from '../recorder'
import { deliverRun, type FlakemetryDeliveryOptions, resolveRunContext } from '../runtime'

const NOW = new Date('2026-12-17T10:00:00.000Z')
const KEY = 'local-00000001'
const SLOW_RUNNER_MS = 60_000

let server: Server
let endpoint: string
let requests: { path: string; bytes: number }[]
let runs: IngestRunBatch[]
let traces: Map<string, OtlpTraceGroup['spans'][number]['span'][]>
let refuse: (path: string, earlier: number) => number | null
let lines: string[]

const hold = (body: string): void => {
  const { traces: groups } = groupOtlpSpansByTrace(otlpTraceRequestSchema.parse(JSON.parse(body)))
  for (const group of groups) {
    const spans = [...(traces.get(group.traceId) ?? []), ...group.spans.map(({ span }) => span)]
    traces.set(group.traceId, spans)
    const declared = group.runSpan && declaredSpanCount(group.runSpan)
    if (declared !== spans.length) continue
    const parts = spans.map((span) => ({ resource: 'sdk', span }))
    runs.push(assembleOtlpRun({ sdk: group.resources[0] }, parts))
  }
}

beforeEach(async () => {
  requests = []
  runs = []
  traces = new Map()
  lines = []
  refuse = () => null
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const path = request.url ?? ''
      const raw = Buffer.concat(chunks)
      const body = request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw
      const refused =
        refuse(path, requests.filter((earlier) => earlier.path === path).length) ??
        (body.length > MAX_REQUEST_BYTES ? 413 : null)
      requests.push({ path, bytes: body.length })
      response.writeHead(refused ?? 200, {
        'content-type': 'application/json',
        ...(refused === 503 ? { 'retry-after': '0' } : {}),
      })
      if (refused) return response.end('{}')
      if (path === '/v1/traces') {
        hold(body.toString('utf8'))
        return response.end('{}')
      }
      const batch = ingestRunBatchSchema.parse(JSON.parse(body.toString('utf8')))
      runs.push(batch)
      const ack = { receiptId: 'r-1', acceptedExecutions: batch.executions.length }
      return response.end(JSON.stringify(ack))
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
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

const step = (name: string, overrides: Partial<RecordedStep> = {}): RecordedStep => ({
  name,
  kind: 'step',
  startedAt: NOW,
  durationMs: 1,
  ...overrides,
})

const testWith = (title: string, steps: RecordedStep[]): RecordedTest => ({
  filePath: 'checkout.spec.ts',
  suite: 'checkout',
  title,
  status: 'pass',
  startedAt: NOW,
  durationMs: 100,
  steps,
})

const steps = (count: number): RecordedStep[] =>
  Array.from({ length: count }, (_, index) =>
    step(`locator.click(getByRole('button', { name: 'Save ${index}' }))`),
  )

const recorderOf = (tests: readonly RecordedTest[]): TestRunRecorder => {
  const recorder = new TestRunRecorder(resolveRunContext({}))
  recorder.startRun(NOW)
  for (const recorded of tests) recorder.record(recorded)
  recorder.finishRun('passed', NOW)
  return recorder
}

const suite = (tests: number, stepsEach: number): RecordedTest[] =>
  Array.from({ length: tests }, (_, index) => testWith(`test ${index}`, steps(stepsEach)))

const deliver = (
  recorder: TestRunRecorder,
  options: FlakemetryDeliveryOptions = {},
  env: Record<string, string> = {},
): Promise<void> =>
  deliverRun(recorder, KEY, { endpoint, token: 'fmk_x', ...options }, env, tmpdir())

const spansIn = (batch: IngestRunBatch): number =>
  batch.executions.reduce((total, { spans }) => total + (spans?.length ?? 0), 0)

const pathsOf = (): string[] => [...new Set(requests.map(({ path }) => path))]

const expectEveryRequestToFit = (): void => {
  for (const { bytes } of requests) expect(bytes).toBeLessThanOrEqual(MAX_REQUEST_BYTES)
}

describe('a run larger than one request', () => {
  it.each<{ transport: 'otlp' | 'json'; env: Record<string, string> }>([
    { transport: 'otlp', env: {} },
    { transport: 'otlp', env: { FLAKEMETRY_COMPRESSION: 'gzip' } },
    { transport: 'json', env: {} },
  ])(
    'arrives whole, as one run, over $transport with $env',
    async ({ transport, env }) => {
      await deliver(recorderOf(suite(700, 80)), { transport }, env)

      expect(lines).toEqual([])
      expect(requests.length).toBeGreaterThan(1)
      expectEveryRequestToFit()
      expect(pathsOf()).toEqual(['/v1/traces'])
      expect(runs).toHaveLength(1)
      expect(runs[0]!.idempotencyKey).toBe(KEY)
      expect(runs[0]!.executions).toHaveLength(700)
      expect(spansIn(runs[0]!)).toBe(700 * 80)
    },
    SLOW_RUNNER_MS,
  )

  it(
    'arrives complete at 5,000 executions with steps, cut where the assembly has its limit',
    async () => {
      await deliver(recorderOf(suite(5000, 25)))

      expect(lines).toEqual([])
      expectEveryRequestToFit()
      expect(runs.map((run) => run.idempotencyKey)).toEqual([`${KEY}-part1`, `${KEY}-part2`])
      expect(new Set(runs.map((run) => run.resource.ciRunId))).toEqual(new Set([KEY]))
      expect(new Set(runs.flatMap((run) => run.executions.map(({ title }) => title))).size).toBe(
        5000,
      )
      expect(runs.reduce((total, run) => total + spansIn(run), 0)).toBe(5000 * 25)
    },
    SLOW_RUNNER_MS,
  )

  it('serialises every span once', async () => {
    const serialise = vi.spyOn(JsonTraceSerializer, 'serializeRequest')

    await deliver(recorderOf(suite(300, 100)))

    const spans = serialise.mock.calls.reduce((total, [given]) => total + given.length, 0)
    expect(requests.length).toBeGreaterThan(1)
    expect(spans).toBe(1 + 300 * 101)
  })

  it(
    'is cut the same way by the client that sends the results file later',
    async () => {
      const recorder = recorderOf(suite(5000, 25))
      const keysAndTitles = () =>
        runs.map((run) => [run.idempotencyKey, run.executions.map(({ title }) => title).sort()])

      await exportRunOverOtlp(recorder, KEY, { endpoint, token: 'fmk_x' })
      const fromReporter = keysAndTitles()
      runs = []
      const client = new IngestClient({ endpoint, token: 'fmk_x' })
      const result = await client.send(recorder.toIngestBatch(KEY))

      expect(result).toMatchObject({ ok: true, ack: { acceptedExecutions: 5000 } })
      expect(keysAndTitles()).toEqual(fromReporter)
    },
    SLOW_RUNNER_MS,
  )

  it(
    'is buffered whole when an export is refused, and arrives on the next run',
    async () => {
      const bufferDir = mkdtempSync(join(tmpdir(), 'flakemetry-buffer-'))
      refuse = (path, earlier) => (path === '/v1/traces' && earlier === 1 ? 500 : null)

      await deliver(recorderOf(suite(700, 80)), { bufferDir })

      expect(lines).toEqual(['flakemetry: upload skipped (status 500, buffered)\n'])
      expect(runs).toHaveLength(0)
      expect(readdirSync(bufferDir)).toHaveLength(1)

      refuse = () => null
      await deliver(recorderOf(suite(1, 1)), { bufferDir })

      expect(runs.map((run) => run.executions.length)).toEqual([700, 1])
      expect(spansIn(runs[0]!)).toBe(700 * 80)
    },
    SLOW_RUNNER_MS,
  )

  it('waits and sends an export again when the server is busy', async () => {
    refuse = (path, earlier) => (path === '/v1/traces' && earlier < 2 ? 503 : null)

    await deliver(recorderOf(suite(2, 2)))

    expect(lines).toEqual([])
    expect(pathsOf()).toEqual(['/v1/traces'])
    expect(requests).toHaveLength(3)
    expect(runs).toHaveLength(1)
  })
})

describe('a test larger than one request', () => {
  const megabytes = (count: number): string => 'x'.repeat(count * 1024 * 1024)
  const heavy = (name: string, children?: RecordedStep[]): RecordedStep =>
    step(name, { attributes: { body: megabytes(3) }, children })

  it.each(['otlp', 'json'] as const)(
    'loses the steps that do not fit and nothing else over %s',
    async (transport) => {
      const large = testWith('large', [
        heavy('first'),
        heavy('second'),
        heavy('third', [step('inside the third')]),
        step('last'),
      ])

      await deliver(
        recorderOf([testWith('before', steps(2)), large, testWith('after', steps(2))]),
        {
          transport,
        },
      )

      expect(lines).toEqual([
        'flakemetry: left out 2 step(s), because 1 test(s) alone are over 8 MB\n',
      ])
      expect(runs).toHaveLength(1)
      const stored = Object.fromEntries(
        runs[0]!.executions.map(({ title, spans }) => [title, spans?.map(({ name }) => name)]),
      )
      expect(stored.large?.sort()).toEqual(['first', 'last', 'second'])
      expect(stored.before).toHaveLength(2)
      expect(stored.after).toHaveLength(2)
    },
  )

  it.each(['otlp', 'json'] as const)(
    'keeps its steps and the start of an endless error over %s',
    async (transport) => {
      const failed = {
        ...testWith('endless', steps(3)),
        status: 'fail' as const,
        error: { type: 'AssertionError', message: `expected ${megabytes(9)}`, stack: 'at a.ts:1' },
      }

      await deliver(recorderOf([failed]), { transport })

      expect(lines).toEqual([
        'flakemetry: left out the end of 1 error text(s), because 1 test(s) alone are over 8 MB\n',
      ])
      expect(runs[0]!.executions[0]!.error?.message).toMatch(/^expected x+$/)
      expect(runs[0]!.executions[0]!.error?.stack).toBe('at a.ts:1')
      expect(spansIn(runs[0]!)).toBe(3)
    },
  )
})

describe('a test with more steps than the server keeps', () => {
  it('keeps the steps nearest to the test first', () => {
    const outer = Array.from({ length: 300 }, (_, index) =>
      step(`outer ${index}`, { children: [step(`inner ${index}`)] }),
    )

    const [execution] = recorderOf([testWith('long', outer)]).toIngestBatch(KEY).executions
    const names = execution!.spans!.map(({ name }) => name)

    expect(names).toHaveLength(500)
    expect(names.filter((name) => name.startsWith('outer'))).toHaveLength(300)
    expect(names.slice(0, 2)).toEqual(['outer 0', 'inner 0'])
  })
})
