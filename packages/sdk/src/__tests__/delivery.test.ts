import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  type IngestRunBatch,
  ingestRunBatchSchema,
  MAX_EXECUTIONS_PER_BATCH,
  otlpToIngestBatch,
  otlpTraceRequestSchema,
  recordedRunSchema,
} from '@flakemetry/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deliverSafely, recordSafely } from '../guard'
import { type RecordedTest, type RunContext, TestRunRecorder } from '../recorder'
import { deliverRun, type FlakemetryDeliveryOptions, resolveRunContext } from '../runtime'

const NOW = new Date('2026-12-17T10:00:00.000Z')
const KEY = 'local-00000001'

let directory: string
let server: Server
let endpoint: string
let batches: IngestRunBatch[]
let traces: IngestRunBatch[]
let presignedAs: string[]
let refuse: (path: string, body: string) => number | null
let lines: string[]

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'flakemetry-delivery-'))
  batches = []
  traces = []
  lines = []
  presignedAs = []
  refuse = () => null
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const path = request.url ?? ''
      const body = Buffer.concat(chunks).toString('utf8')
      const refused = refuse(path, body)
      response.writeHead(refused ?? 200, { 'content-type': 'application/json' })
      if (refused) return response.end('{}')
      if (path === '/v1/traces') {
        traces.push(
          ingestRunBatchSchema.parse(
            otlpToIngestBatch(otlpTraceRequestSchema.parse(JSON.parse(body))),
          ),
        )
        return response.end('{}')
      }
      if (path !== '/v1/ingest') {
        const items = presignedAs.map((name) => ({
          executionIndex: 0,
          name,
          key: name,
          uploadUrl: `${endpoint}/bucket/${name}`,
        }))
        return response.end(JSON.stringify({ items }))
      }
      const batch = ingestRunBatchSchema.parse(JSON.parse(body))
      batches.push(batch)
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

const test = (overrides: Partial<RecordedTest> = {}): RecordedTest => ({
  filePath: 'login.spec.ts',
  suite: 'auth',
  title: 'logs in',
  status: 'pass',
  startedAt: NOW,
  durationMs: 10,
  ...overrides,
})

const recorderOf = (
  tests: readonly RecordedTest[],
  context: Partial<RunContext> = {},
): TestRunRecorder => {
  const recorder = new TestRunRecorder({ ...resolveRunContext({}), ...context })
  recorder.startRun(NOW)
  for (const recorded of tests) recorder.record(recorded)
  recorder.finishRun(tests.some(({ status }) => status === 'fail') ? 'failed' : 'passed', NOW)
  return recorder
}

const manyTests = (count: number): RecordedTest[] =>
  Array.from({ length: count }, (_, index) => test({ title: `test ${index}` }))

const deliver = (
  recorder: TestRunRecorder,
  options: FlakemetryDeliveryOptions = {},
  env: Record<string, string> = {},
): Promise<void> =>
  deliverRun(recorder, KEY, { endpoint, token: 'fmk_x', ...options }, env, directory)

const json = { transport: 'json' as const }

const fileInTheWay = (): string => {
  const path = join(directory, 'taken')
  writeFileSync(path, 'a file, not a directory')
  return path
}

const expectOneLine = (pattern: RegExp): void => {
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatch(pattern)
  expect(lines[0]).toMatch(/^flakemetry: [^\n]+\n$/)
}

describe('a delivery that fails', () => {
  it('says which field broke the contract and resolves', async () => {
    await deliver(recorderOf([test()], { commitSha: 'v1.2.3', branch: '' }), json)

    expectOneLine(/the run was not delivered \(resource\.commitSha: .+, and 1 more\)/)
    expect(batches).toHaveLength(0)
  })

  it('sends the run when the results file cannot be written', async () => {
    const outputFile = join(fileInTheWay(), 'results.json')

    await deliver(recorderOf([test()]), { ...json, outputFile })

    expectOneLine(/the results file was not written \(E\w+: /)
    expect(batches).toHaveLength(1)
  })

  it('sends the run when the artifacts are refused', async () => {
    writeFileSync(join(directory, 'shot.png'), 'pixels')
    const artifacts = [{ name: 'shot', contentType: 'image/png', path: 'shot.png' }]
    refuse = (path) => (path.endsWith('/presign') ? 500 : null)

    await deliver(recorderOf([test({ artifacts })]), json)

    expectOneLine(/artifact upload skipped \(presign failed with status 500\)/)
    expect(batches).toHaveLength(1)
  })

  it('sends the run and says why when the storage refuses a file', async () => {
    writeFileSync(join(directory, 'shot.png'), 'pixels')
    const artifacts = [{ name: 'shot', contentType: 'image/png', path: 'shot.png' }]
    presignedAs = ['shot']
    refuse = (path) => (path.startsWith('/bucket/') ? 403 : null)

    await deliver(recorderOf([test({ artifacts })]), json)

    expectOneLine(/: 1 artifact\(s\) refused by the storage with status 403\n/)
    expect(batches[0]!.executions[0]!.artifacts![0]!.key).toBeUndefined()
  })

  it('sends the run when CODEOWNERS is refused', async () => {
    writeFileSync(join(directory, 'CODEOWNERS'), '* @acme/web')
    refuse = (path) => (path === '/v1/codeowners' ? 403 : null)

    await deliver(recorderOf([test()]), json)

    expectOneLine(/CODEOWNERS sync skipped \(the server did not accept it: status 403\)/)
    expect(batches).toHaveLength(1)
  })

  it('sends the run when the notification routing in the config is not valid', async () => {
    writeFileSync(
      join(directory, 'flakemetry.yml'),
      'notifications:\n  channels:\n    - name: x\n      kind: pigeon\n',
    )

    await deliver(recorderOf([test()]), json)

    expectOneLine(/notification routing sync skipped \(/)
    expect(batches).toHaveLength(1)
  })

  it('sends the run when the buffer directory cannot be read', async () => {
    await deliver(recorderOf([test()]), { ...json, bufferDir: fileInTheWay() })

    expectOneLine(/buffered runs not sent \(E\w+: /)
    expect(batches).toHaveLength(1)
  })

  it('says why a refused run could not be buffered either', async () => {
    refuse = (path) => (path === '/v1/ingest' ? 503 : null)

    await deliver(recorderOf([test()]), { ...json, bufferDir: join(fileInTheWay(), 'buffer') })

    expectOneLine(/upload skipped \(status 503, not buffered: E\w+: /)
  })

  it('names the network problem', async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))

    await deliver(recorderOf([test()]), json)

    expectOneLine(/upload skipped \(fetch failed: connect ECONNREFUSED .+\)/)
  })

  it('uses one line for a run that neither transport could send', async () => {
    refuse = () => 400

    await deliver(recorderOf([test()]))

    expectOneLine(/upload skipped \(status 400, over otlp: .+\)/)
  })

  it('says that the run went as json when only the otlp export was refused', async () => {
    refuse = (path) => (path === '/v1/traces' ? 400 : null)

    await deliver(recorderOf([test()]))

    expectOneLine(/sent as json, because the otlp export failed \(.+\)/)
    expect(batches).toHaveLength(1)
  })
})

describe('the guards a reporter puts around its own work', () => {
  it('turns a failure while recording into one line', () => {
    recordSafely(() => {
      throw new Error('first line\nsecond line')
    })

    expectOneLine(/an event was not recorded \(first line second line\)/)
  })

  it('turns a failure before the delivery into one line', async () => {
    await deliverSafely(() => {
      throw new TypeError('no such file')
    })

    expectOneLine(/the run was not delivered \(no such file\)/)
  })
})

describe('a field that does not fit the contract', () => {
  const only = (tests: readonly RecordedTest[]) =>
    recorderOf(tests).toIngestBatch(KEY).executions[0]!

  it.each(['', '  \n', undefined])('gives an error with the message %j a default', (message) => {
    const error = { type: 'TypeError', message: message as string, stack: 'at a.js:1' }

    expect(only([test({ status: 'fail', error })]).error).toEqual({
      ...error,
      message: 'test failed',
    })
  })

  it('gives a step the same care as a test', () => {
    const step = {
      name: '',
      kind: 'step' as const,
      startedAt: NOW,
      durationMs: -1,
      error: { message: '' },
    }

    expect(only([test({ steps: [{ ...step, children: [step] }] })]).spans).toMatchObject([
      { name: '(no title)', durationMs: 0, error: { message: 'step failed' } },
      { name: '(no title)', durationMs: 0, error: { message: 'step failed' } },
    ])
  })

  it('keeps a test with no title, a broken clock and a nameless attachment', () => {
    const broken = test({
      title: '',
      startedAt: new Date(Number.NaN),
      durationMs: -1,
      artifacts: [{ name: '', contentType: '', path: 'shot.png' }],
    })

    expect(only([broken])).toMatchObject({
      title: '(no title)',
      startedAt: NOW,
      durationMs: 0,
      artifacts: [{ name: 'attachment', path: 'shot.png' }],
    })
  })

  it.each([
    { what: 'a test and a step longer than can be stored', durationMs: 2 ** 31 },
    { what: 'a test and a step with an endless duration', durationMs: Infinity },
  ])('keeps $what with no duration', ({ durationMs }) => {
    const step = { name: 'click', kind: 'step' as const, startedAt: NOW, durationMs }

    expect(only([test({ durationMs, steps: [step] })])).toMatchObject({
      durationMs: 0,
      spans: [{ durationMs: 0 }],
    })
  })

  it('counts the tests of a run whose clock was set while it ran', () => {
    const recorder = new TestRunRecorder(resolveRunContext({}))
    recorder.startRun(new Date('1970-01-01T00:00:07.000Z'))
    recorder.record(test({ durationMs: 1200 }))
    recorder.record(test({ durationMs: 800 }))
    recorder.finishRun('passed', NOW)

    expect(recorder.toIngestBatch(KEY).run).toMatchObject({
      startedAt: new Date(NOW.getTime() - 2000),
      finishedAt: NOW,
    })
  })

  it('gives a test and a step from before the clock was set the start of the run', () => {
    const early = new Date('1970-01-01T00:00:08.000Z')
    const steps = [{ name: 'click', kind: 'step', startedAt: early, durationMs: 5 } as const]
    const recorder = recorderOf([test({ startedAt: early, steps }), test({ steps })])

    const { executions } = recorder.toIngestBatch(KEY)
    expect(executions.map(({ startedAt }) => startedAt)).toEqual([NOW, NOW])
    expect(executions.map(({ spans }) => spans?.[0]?.startedAt)).toEqual([NOW, NOW])
  })

  it('ends a run by its tests when the clock went back to 1970 before the end', () => {
    const recorder = new TestRunRecorder(resolveRunContext({}))
    recorder.startRun(NOW)
    recorder.record(test({ durationMs: 1200 }))
    recorder.finishRun('passed', new Date('1970-01-01T00:00:09.000Z'))

    expect(recorder.toIngestBatch(KEY).run.finishedAt).toEqual(new Date(NOW.getTime() + 1200))
  })

  it('dates a run that recorded nothing by its delivery', () => {
    const before = Date.now()
    const { run } = new TestRunRecorder(resolveRunContext({})).toIngestBatch(KEY)
    expect(run.startedAt.getTime()).toBeGreaterThanOrEqual(before)
  })

  it('takes a run up to the longest duration as it is', () => {
    const finishedAt = new Date(NOW.getTime() + 2 ** 31 - 1)
    const recorder = new TestRunRecorder(resolveRunContext({}))
    recorder.startRun(NOW)
    recorder.finishRun('passed', finishedAt)

    expect(recorder.toIngestBatch(KEY).run.finishedAt).toEqual(finishedAt)
  })

  it('shortens a long variant for the run and keeps it whole on the tests', () => {
    const variant = 'x'.repeat(130)
    const batch = recorderOf([test()], { variant }).toIngestBatch(KEY)

    expect(batch.resource.variant).toHaveLength(100)
    expect(batch.executions[0]?.params).toEqual({ variant })
  })

  it('sends a run without a commit that is not a SHA, and says so', async () => {
    const context = resolveRunContext({ FLAKEMETRY_COMMIT_SHA: 'v1.2.3' })
    await deliver(recorderOf([test()], context), json)

    expectOneLine(/the commit was left out of the run \("v1\.2\.3" is not a commit SHA\)/)
    expect(batches[0]?.resource.commitSha).toBe('0000000')
  })

  it('takes the commit that is a SHA when the CI names something else', () => {
    const context = resolveRunContext({
      JENKINS_URL: 'https://ci.test',
      GIT_COMMIT: 'origin/main',
      FLAKEMETRY_COMMIT_SHA: ' abc1234\n',
    })

    expect(context.commitSha).toBe('abc1234')
    expect(lines).toEqual([])
  })
})

describe('a run over the limit of one batch', () => {
  const size = MAX_EXECUTIONS_PER_BATCH + 400
  const titles = (sent: readonly IngestRunBatch[]) =>
    sent.flatMap((batch) => batch.executions.map(({ title }) => title))

  it.each([
    { transport: 'json' as const, sent: () => batches },
    { transport: 'otlp' as const, sent: () => traces },
  ])('arrives complete over $transport', async ({ transport, sent }) => {
    const tests = manyTests(size)
    tests[0] = { ...tests[0]!, status: 'fail' }
    tests[1] = { ...tests[1]!, status: 'fail' }
    tests.push(test({ title: 'test 0', status: 'flaky', attempt: 2, retryOfIndex: 0 }))

    await deliver(recorderOf(tests), { transport })

    expect(lines).toEqual([])
    expect(sent().map((batch) => batch.idempotencyKey)).toEqual([`${KEY}-part1`, `${KEY}-part2`])
    expect(sent().map((batch) => batch.resource.ciRunId)).toEqual([KEY, KEY])
    expect(sent().map((batch) => batch.run.status)).toEqual(['failed', 'passed'])
    expect(new Set(titles(sent()))).toEqual(new Set(tests.map(({ title }) => title)))
    expect(titles(sent())).toHaveLength(size + 1)
    const retry = sent()[0]!.executions.find(({ attempt }) => attempt === 2)
    expect(sent()[0]!.executions[retry!.retryOfIndex!]?.title).toBe('test 0')
  })

  it('sends as json only the parts that otlp did not take', async () => {
    refuse = (path, body) => (path === '/v1/traces' && body.includes('-part2') ? 413 : null)

    await deliver(recorderOf(manyTests(size)))

    expectOneLine(/sent as json, because the otlp export failed/)
    expect(traces.map((batch) => batch.idempotencyKey)).toEqual([`${KEY}-part1`])
    expect(batches.map((batch) => batch.idempotencyKey)).toEqual([`${KEY}-part2`])
  })

  it('sends and buffers each part on its own', async () => {
    const bufferDir = join(directory, 'buffer')
    refuse = (path, body) => (path === '/v1/ingest' && body.includes('-part1"') ? 503 : null)

    await deliver(recorderOf(manyTests(size)), { ...json, bufferDir })

    expectOneLine(/upload skipped \(1 of 2 parts not sent: status 503, buffered\)/)
    expect(batches.map((batch) => batch.idempotencyKey)).toEqual([`${KEY}-part2`])

    refuse = () => null
    await deliver(recorderOf([test()]), { ...json, bufferDir })

    expect(batches[1]?.idempotencyKey).toBe(`${KEY}-part1`)
    expect(titles(batches.slice(0, 2))).toHaveLength(size)
  })

  it('is sampled as one run', async () => {
    const tests = manyTests(size)
    tests[size - 1] = { ...tests[size - 1]!, status: 'fail' }

    await deliver(recorderOf(tests), { ...json, sampleRate: 0 })

    expect(titles(batches)).toHaveLength(size)
  })

  it('is one results file under the key of the whole run', async () => {
    const outputFile = join(directory, 'results.json')

    await deliver(recorderOf(manyTests(size)), { outputFile, endpoint: undefined })

    const written = recordedRunSchema.parse(JSON.parse(readFileSync(outputFile, 'utf8')))
    expect(written.idempotencyKey).toBe(KEY)
    expect(written.executions).toHaveLength(size)
  })
})
