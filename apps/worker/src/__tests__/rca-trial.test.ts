import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import {
  ACTIVE_RCA_PROMPT_VERSION,
  buildRcaPrompt,
  type LlmProvider,
  type LlmRequest,
  RCA_PROMPT_VERSIONS,
} from '@flakemetry/ai'
import { computeErrorSignature } from '@flakemetry/core'
import { afterEach, describe, expect, it } from 'vitest'

import { rcaInputFor, signFailure } from '../rca'
import {
  buildReport,
  collectSignatures,
  explainUnparsed,
  type HistoryBatch,
  MAX_TRIAL_SIGNATURES,
  median,
  parseTrialArgs,
  pickSignatures,
  readHistory,
  renderSummary,
  runTrial,
  type SignatureCandidate,
} from '../rca-trial'

const ANSWER =
  '{"summary":"server changed","likelyCause":"the API now answers 201","suggestedAction":"expect 201","confidence":0.7}'

const failure = (title: string, message: string, stack: string | null = null) => ({
  filePath: 'tests/rooms.test.ts',
  suite: 'rooms',
  title,
  errorType: 'AssertionError',
  errorMessage: message,
  errorStack: stack,
})

const execution = (title: string, message: string | null, stack: string | null = null) => ({
  filePath: 'tests/rooms.test.ts',
  suite: 'rooms',
  title,
  status: message ? 'fail' : 'pass',
  startedAt: '2026-11-27T08:00:00Z',
  durationMs: 120,
  ...(message ? { error: { type: 'AssertionError', message, stack } } : {}),
})

const batchOf = (key: string, executions: ReturnType<typeof execution>[]) => ({
  contractVersion: '0.1.0',
  idempotencyKey: `run-${key}`,
  resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
  run: { status: 'failed', startedAt: '2026-11-27T08:00:00Z' },
  executions,
})

const parsedBatch = (project: string, source: string, executions: ReturnType<typeof execution>[]) =>
  ({ project, source, batch: batchOf(source, executions) }) as unknown as HistoryBatch

const providerAnswering = (...answers: (string | Error)[]) => {
  const requests: LlmRequest[] = []
  const provider: LlmProvider = {
    name: 'fake',
    model: 'fake-3b',
    async complete(request) {
      requests.push(request)
      const answer = answers[requests.length - 1] ?? ANSWER
      if (answer instanceof Error) throw answer
      return { text: answer, inputTokens: 300, outputTokens: 60 }
    },
  }
  return { provider, requests }
}

const steppingClock = (stepMs: number) => {
  let now = 0
  return () => {
    now += stepMs
    return now
  }
}

describe('signFailure', () => {
  it('signs the scrubbed text, so a secret never shapes or reaches the signature', () => {
    const signed = signFailure({
      filePath: 'tests/login.test.ts',
      errorMessage: 'login failed for andrii@example.com after 3 tries',
      errorStack: 'at /Users/andrii/app/login.ts:12:5',
    })

    expect(signed.message).toBe('login failed for [REDACTED_EMAIL] after 3 tries')
    expect(signed.stack).toBe('at /Users/[REDACTED]/app/login.ts:12:5')
    expect(signed.signature).toEqual(computeErrorSignature(signed.message, signed.stack))
    expect(signed.signature.template).not.toContain('andrii')
  })

  it('gives failures that differ only in volatile detail one signature', () => {
    const timeout = (errorMessage: string) => ({
      filePath: 'tests/login.test.ts',
      errorMessage,
      errorStack: null,
    })
    const first = signFailure(timeout('Timeout 30000ms exceeded'))
    const second = signFailure(timeout('Timeout 45000ms exceeded'))

    expect(first.stack).toBeNull()
    expect(first.signature.normalizedHash).toBe(second.signature.normalizedHash)
  })
})

describe('rcaInputFor', () => {
  it('hands the analysis the test and its error as recorded, with the earlier analyses', () => {
    const input = rcaInputFor(
      failure('creates a room', 'expected 201 to be 200', 'at rooms.ts:4'),
      { similarPast: [{ summary: 'status changed', resolution: 'expect 201' }] },
    )

    expect(input).toEqual({
      testTitle: 'creates a room',
      suite: 'rooms',
      filePath: 'tests/rooms.test.ts',
      error: { type: 'AssertionError', message: 'expected 201 to be 200', stack: 'at rooms.ts:4' },
      similarPast: [{ summary: 'status changed', resolution: 'expect 201' }],
    })
    expect(buildRcaPrompt(input)).toContain('Test: rooms › creates a room')
  })
})

describe('parseTrialArgs', () => {
  it('requires the history directory', () => {
    expect(parseTrialArgs([])).toMatchObject({
      ok: false,
      reason: expect.stringContaining('history'),
    })
  })

  it('analyses ten signatures unless told otherwise', () => {
    expect(parseTrialArgs(['--history', 'h'])).toEqual({
      ok: true,
      args: { history: 'h', signatures: 10, requested: 10, out: undefined, summary: undefined },
    })
  })

  it('caps the signatures and remembers how many were asked for', () => {
    const parsed = parseTrialArgs(['--history', 'h', '--signatures', '40', '--out', 'r.json'])
    expect(parsed).toMatchObject({
      ok: true,
      args: { signatures: MAX_TRIAL_SIGNATURES, requested: 40, out: 'r.json' },
    })
  })

  it.each(['0', '-3', '2.5', 'ten'])('refuses %s signatures', (value) => {
    expect(parseTrialArgs(['--history', 'h', '--signatures', value])).toMatchObject({ ok: false })
  })
})

describe('readHistory', () => {
  let root: string | undefined

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it('reads every project in name order and its batches in time order, through the ingest contract', () => {
    root = mkdtempSync(join(tmpdir(), 'rca-trial-'))
    const write = (project: string, name: string, key: string) => {
      mkdirSync(join(root!, project), { recursive: true })
      writeFileSync(
        join(root!, project, name),
        gzipSync(JSON.stringify(batchOf(key, [execution('a', 'boom')]))),
      )
    }
    write('restful-booker', '20261102T000000000Z__r2.json.gz', 'later')
    write('restful-booker', '20261101T000000000Z__r1.json.gz', 'earlier')
    write('mobile', '20261103T000000000Z__r3.json.gz', 'mobile1')
    writeFileSync(join(root, 'README.md'), '# history')
    writeFileSync(join(root, 'mobile', 'notes.txt'), 'not a batch')
    mkdirSync(join(root, '.git'))

    const batches = readHistory(root)

    expect(batches.map((entry) => `${entry.project}/${entry.batch.idempotencyKey}`)).toEqual([
      'mobile/run-mobile1',
      'restful-booker/run-earlier',
      'restful-booker/run-later',
    ])
    expect(batches[0]!.batch.run.startedAt).toBeInstanceOf(Date)
  })
})

describe('collectSignatures and pickSignatures', () => {
  const history = [
    parsedBatch('restful-booker', 'b1', [
      execution('creates a room', 'expected 201 to be 200'),
      execution('creates a booking', 'expected 201 to be 200'),
      execution('passes', null),
      execution('logs out', 'Network failure: https://example.org/logout'),
    ]),
    parsedBatch('restful-booker', 'b2', [
      execution('creates a room', 'expected 201 to be 200'),
      execution('validates a token', "expected '' to deeply equal { error: 'Invalid token' }"),
      execution('validates a token', "expected '' to deeply equal { error: 'Invalid token' }"),
    ]),
    parsedBatch('mobile', 'm1', [execution('logs in', 'App did not reach Login or Home in 30s')]),
    parsedBatch('mobile', 'm2', [
      execution('adds a task', 'App did not reach Login or Home in 45s'),
    ]),
    parsedBatch('playwright', 'p1', [execution('checks out', null)]),
  ]

  it('counts each signature once per failure and keeps its first failure as the one to analyse', () => {
    const byProject = collectSignatures(history)

    expect([...byProject.keys()]).toEqual(['restful-booker', 'mobile'])
    const booker = byProject.get('restful-booker')!
    expect(booker.map((candidate) => [candidate.occurrences, candidate.tests])).toEqual([
      [3, 2],
      [2, 1],
      [1, 1],
    ])
    expect(booker[0]!.firstSeen).toBe('b1')
    expect(booker[0]!.failure.title).toBe('creates a room')
    expect(byProject.get('mobile')![0]).toMatchObject({
      occurrences: 2,
      tests: 2,
      failure: { title: 'logs in' },
    })
  })

  it('takes the most frequent signature of each project in turn, up to the limit', () => {
    const picked = pickSignatures(collectSignatures(history), 3)

    expect(picked.map((candidate) => `${candidate.project}:${candidate.occurrences}`)).toEqual([
      'mobile:2',
      'restful-booker:3',
      'restful-booker:2',
    ])
  })

  it('stops when every signature is taken', () => {
    expect(pickSignatures(collectSignatures(history), 25)).toHaveLength(4)
    expect(pickSignatures(new Map(), 10)).toEqual([])
  })
})

describe('explainUnparsed', () => {
  it.each([
    ['', 'nothing'],
    ['The test failed because the server changed.', 'no JSON object'],
    ['{"summary": "cut off', 'no JSON object'],
    ['{"summary": "a", likelyCause: b}', 'not valid JSON'],
  ])('names why %j did not parse', (text, reason) => {
    expect(explainUnparsed(text)).toContain(reason)
  })

  it('names the fields that broke the schema', () => {
    const reason = explainUnparsed(
      '{"summary":"a","likelyCause":"b","suggestedAction":"c","confidence":"high"}',
    )
    expect(reason).toContain('does not match the analysis schema')
    expect(reason).toContain('confidence')
  })
})

describe('runTrial', () => {
  const candidates = (): SignatureCandidate[] =>
    pickSignatures(
      collectSignatures([
        parsedBatch('restful-booker', 'b1', [
          execution('creates a room', 'expected 201 to be 200 for ops@example.com'),
        ]),
        parsedBatch('mobile', 'm1', [execution('logs in', 'App did not reach Login or Home')]),
        parsedBatch('mobile', 'm2', [execution('adds a task', 'Add task form did not open')]),
      ]),
      3,
    )

  it('runs each signature through the active prompt with its error scrubbed, and times it', async () => {
    const { provider, requests } = providerAnswering(ANSWER, ANSWER, ANSWER)

    const entries = await runTrial(provider, candidates(), { clock: steppingClock(1500) })

    expect(requests).toHaveLength(3)
    for (const request of requests) {
      expect(request.system).toBe(RCA_PROMPT_VERSIONS[ACTIVE_RCA_PROMPT_VERSION])
      expect(request.prompt).not.toContain('ops@example.com')
    }
    const booker = entries.find((entry) => entry.project === 'restful-booker')!
    expect(requests[1]!.prompt).toContain('[REDACTED_EMAIL]')
    expect(booker).toMatchObject({
      test: 'rooms › creates a room',
      analysis: { likelyCause: 'the API now answers 201', confidence: 0.7 },
      problem: null,
      response: null,
      seconds: 1.5,
      inputTokens: 300,
      outputTokens: 60,
    })
    expect(booker.excerpt).toContain('[REDACTED_EMAIL]')
    expect(booker.excerpt).not.toContain('ops@example.com')
  })

  it('keeps going past an answer that does not parse and a request that fails, saying why', async () => {
    const { provider } = providerAnswering(
      'I think the app was slow.',
      new Error('The operation was aborted due to timeout'),
      ANSWER,
    )
    const seen: number[] = []

    const entries = await runTrial(provider, candidates(), {
      clock: steppingClock(1000),
      onEntry: (_, index) => seen.push(index),
    })

    expect(seen).toEqual([0, 1, 2])
    expect(entries[0]).toMatchObject({
      analysis: null,
      problem: 'the answer holds no JSON object',
      response: 'I think the app was slow.',
    })
    expect(entries[1]).toMatchObject({
      analysis: null,
      problem: 'the request failed: The operation was aborted due to timeout',
      response: null,
      inputTokens: null,
    })
    expect(entries[2]!.analysis).not.toBeNull()
  })
})

describe('median', () => {
  it('takes the middle value, or the mean of the two middle values', () => {
    expect(median([9, 1, 5])).toBe(5)
    expect(median([4, 1, 3, 10])).toBe(3.5)
    expect(median([])).toBe(0)
  })
})

describe('buildReport and renderSummary', () => {
  const host = { cpu: 'AMD EPYC 7763 64-Core Processor', cpus: 4, memoryGb: 15.6 }

  const report = async () => {
    const byProject = collectSignatures([
      parsedBatch('restful-booker', 'b1', [
        execution('creates a room', 'expected 201 to be 200', 'AssertionError\n~~~~ at rooms.ts:4'),
      ]),
      parsedBatch('mobile', 'm1', [execution('logs in', 'App did not reach Login or Home')]),
    ])
    const { provider } = providerAnswering(
      '{"summary":"a","likelyCause":"b","suggestedAction":"c","confidence":"high"}',
      ANSWER,
    )
    const clock = (() => {
      const times = [0, 4000, 4000, 14000]
      return () => times.shift() ?? 0
    })()
    const entries = await runTrial(provider, pickSignatures(byProject, 10), { clock })
    return buildReport({ ...provider, temperature: 0 }, byProject, 40, entries, host)
  }

  it('totals what parsed and how long it took', async () => {
    const built = await report()

    expect(built).toMatchObject({
      provider: 'fake',
      model: 'fake-3b',
      temperature: 0,
      promptVersion: ACTIVE_RCA_PROMPT_VERSION,
      host,
      signaturesInHistory: { 'restful-booker': 1, mobile: 1 },
      requested: 40,
      totals: {
        analysed: 2,
        parsed: 1,
        unparsed: 1,
        medianSeconds: 7,
        maxSeconds: 10,
        totalSeconds: 14,
      },
    })
  })

  it('writes each signature with its excerpt, its analysis or why it has none, and the totals', async () => {
    const summary = renderSummary(await report())

    expect(summary).toContain('App did not reach Login or Home')
    expect(summary).toContain('- **Not parsed:** the JSON does not match the analysis schema')
    expect(summary).toContain('- **Likely cause:** the API now answers 201')
    expect(summary).toContain('- **Suggested action:** expect 201')
    expect(summary).toContain('- **Confidence:** 0.7')
    expect(summary).toContain('- **Time:** 4.0 s')
    expect(summary).toContain('- **Time:** 10.0 s')
    expect(summary).toContain('| Parsed | 1 of 2 |')
    expect(summary).toContain('| Not parsed | 1 |')
    expect(summary).toContain('| Median per signature | 7.0 s |')
    expect(summary).toContain('| Slowest signature | 10.0 s |')
    expect(summary).toContain('| Model | `fake-3b` (fake) |')
    expect(summary).toContain('| Temperature | 0 |')
    expect(summary).toContain(`| Prompt version | ${ACTIVE_RCA_PROMPT_VERSION} |`)
    expect(summary).toContain(`40 were asked for and the cap is ${MAX_TRIAL_SIGNATURES}`)
    expect(summary).toContain(
      '~~~~~text\nexpected 201 to be 200\nAssertionError\n~~~~ at rooms.ts:4\n~~~~~',
    )
  })
})
