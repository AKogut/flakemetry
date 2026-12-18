import { describe, expect, it, vi } from 'vitest'

import type { LlmProvider } from '../provider'
import {
  ACTIVE_RCA_PROMPT_VERSION,
  analyzeFailure,
  buildRcaPrompt,
  buildRcaRequest,
  isReadable,
  MAX_PRIOR_ANALYSES,
  parseRcaAnalysis,
  RCA_PROMPT_VERSIONS,
} from '../rca'

const fakeProvider = (text: string, usage = { input: 100, output: 40 }): LlmProvider => ({
  name: 'fake',
  model: 'fake-model',
  complete: vi.fn(async () => ({ text, inputTokens: usage.input, outputTokens: usage.output })),
})

const input = {
  testTitle: 'logs in',
  suite: 'auth',
  filePath: 'e2e/login.spec.ts',
  error: { type: 'TimeoutError', message: 'Timeout for andrii@example.com', stack: null },
}

describe('buildRcaPrompt', () => {
  it('scrubs PII from the error before it reaches the model', () => {
    const prompt = buildRcaPrompt(input)
    expect(prompt).toContain('[REDACTED_EMAIL]')
    expect(prompt).not.toContain('andrii@example.com')
    expect(prompt).toContain('e2e/login.spec.ts')
  })

  it('scrubs the title, the suite and the file path of the test as well', () => {
    const prompt = buildRcaPrompt({
      ...input,
      testTitle: 'logs in as jane@example.com with password=hunter2',
      suite: 'accounts of john@example.com',
      filePath: '/Users/jane/shop/e2e/login.spec.ts',
    })

    expect(prompt).toContain(
      'Test: accounts of [REDACTED_EMAIL] › logs in as [REDACTED_EMAIL] with password=[REDACTED]',
    )
    expect(prompt).toContain('File: /Users/[REDACTED]/shop/e2e/login.spec.ts')
    expect(prompt).not.toMatch(/jane|john|hunter2/)
  })

  it.each(['v1', 'v2', 'v3', 'v4'])(
    'scrubs the earlier analyses that prompt %s shows',
    (promptVersion) => {
      const prompt = buildRcaPrompt({
        ...input,
        promptVersion,
        similarPast: [
          {
            summary: 'the account jane@example.com is locked',
            resolution: 'ask ops@example.com to unlock it',
          },
        ],
      })

      expect(prompt).toContain('the account [REDACTED_EMAIL] is locked')
      expect(prompt).toContain('ask [REDACTED_EMAIL] to unlock it')
      expect(prompt).not.toContain('@example.com')
    },
  )
})

describe('parseRcaAnalysis', () => {
  const valid = JSON.stringify({
    summary: 's',
    likelyCause: 'c',
    suggestedAction: 'a',
    confidence: 0.7,
  })

  it('parses a bare JSON object', () => {
    expect(parseRcaAnalysis(valid)?.confidence).toBe(0.7)
  })

  it('extracts JSON wrapped in prose or fences', () => {
    expect(parseRcaAnalysis('Here you go:\n```json\n' + valid + '\n```')?.summary).toBe('s')
  })

  it('returns null on malformed or schema-invalid output', () => {
    expect(parseRcaAnalysis('not json')).toBeNull()
    expect(parseRcaAnalysis('{"summary":"s"}')).toBeNull()
    expect(
      parseRcaAnalysis('{"summary":"s","likelyCause":"c","suggestedAction":"a","confidence":9}'),
    ).toBeNull()
  })
})

describe('analyzeFailure', () => {
  it('returns the analysis, model and summed token cost', async () => {
    const provider = fakeProvider(
      '{"summary":"flaky network","likelyCause":"slow upstream","suggestedAction":"add retry","confidence":0.6}',
    )
    const outcome = await analyzeFailure(provider, input)
    expect(outcome).toMatchObject({ model: 'fake-model', tokenCost: 140 })
    expect(outcome.analysis?.likelyCause).toBe('slow upstream')
    expect(isReadable(outcome)).toBe(true)
  })

  it('says what an answer cost though it cannot be read', async () => {
    const outcome = await analyzeFailure(fakeProvider('sorry, no idea'), input)
    expect(outcome).toMatchObject({ analysis: null, model: 'fake-model', tokenCost: 140 })
    expect(isReadable(outcome)).toBe(false)
  })
})

describe('grounding the prompt in earlier failures', () => {
  const input = {
    testTitle: 'creates an order',
    suite: 'api',
    filePath: 'e2e/orders.spec.ts',
    error: { type: 'Error', message: '422 Unprocessable Entity', stack: null },
  }

  it('puts prior causes and their resolutions in front of the model', () => {
    const prompt = buildRcaPrompt({
      ...input,
      similarPast: [
        { summary: 'Orders API rejects the payload', resolution: 'Send the idempotency header' },
      ],
    })

    expect(prompt).toContain('Orders API rejects the payload')
    expect(prompt).toContain('Send the idempotency header')
  })

  it('says nothing about history when there is none', () => {
    expect(buildRcaPrompt(input)).not.toContain('Earlier failures')
  })

  it('caps how much history it will carry', () => {
    const many = Array.from({ length: 10 }, (_, index) => ({
      summary: `cause ${index}`,
      resolution: `fix ${index}`,
    }))
    const prompt = buildRcaPrompt({ ...input, similarPast: many })

    expect(prompt).toContain(`cause ${MAX_PRIOR_ANALYSES - 1}`)
    expect(prompt).not.toContain(`cause ${MAX_PRIOR_ANALYSES}`)
  })

  it('reports how many past analyses the answer was grounded in', async () => {
    const provider = {
      name: 'fake',
      model: 'fake-model',
      complete: async () => ({
        text: '{"summary":"s","likelyCause":"c","suggestedAction":"a","confidence":0.7}',
        inputTokens: 10,
        outputTokens: 5,
      }),
    }

    const withHistory = await analyzeFailure(provider, {
      ...input,
      similarPast: [{ summary: 'a', resolution: 'b' }],
    })
    const without = await analyzeFailure(provider, input)

    expect(withHistory?.groundedIn).toBe(1)
    expect(without?.groundedIn).toBe(0)
  })
})

describe('mentioning earlier analyses only when there are some', () => {
  const firstFailure = {
    testTitle: 'room creation dataset @data-driven > room case: minimum accepted price',
    suite: 'tests/data-driven/rooms.data.test.ts',
    filePath: 'tests/data-driven/rooms.data.test.ts',
    error: { type: null, message: 'AssertionError: expected 500 to be 200 // Object.is equality' },
  }
  const HISTORY = /\b(?:earlier|previous|prior|past|history|corroborat\w*)\b/i
  const rendered = (request: { system: string; prompt: string }) =>
    `${request.system}\n${request.prompt}`

  it('says nothing of earlier failures to a failure that has none, where v2 invited "consistent with a previous case"', () => {
    expect(rendered(buildRcaRequest({ ...firstFailure, promptVersion: 'v2' }))).toMatch(HISTORY)

    const current = buildRcaRequest(firstFailure)
    expect(current.promptVersion).toBe('v4')
    expect(rendered(current)).not.toMatch(HISTORY)
    expect(rendered(buildRcaRequest({ ...firstFailure, similarPast: [] }))).not.toMatch(HISTORY)
  })

  it('tells the model how to weigh earlier analyses when it carries them', () => {
    const request = buildRcaRequest({
      ...firstFailure,
      similarPast: [{ summary: 'The rooms API rejects the price', resolution: 'Send a price' }],
    })

    expect(request.system).toContain('analyses of failures in other runs of the same project')
    expect(request.system).toContain('rather than forcing a match')
    expect(request.prompt).toContain('The rooms API rejects the price')
  })

  it('keeps v3 free of wording of its own: v1 for a failure on its own, v2 once there is history', () => {
    const v3 = { ...firstFailure, promptVersion: 'v3' }
    const withHistory = { ...v3, similarPast: [{ summary: 'a', resolution: 'b' }] }

    expect(buildRcaRequest(v3).system).toBe(RCA_PROMPT_VERSIONS.v1)
    expect(buildRcaRequest(withHistory).system).toBe(RCA_PROMPT_VERSIONS.v2)
  })

  it('leaves the earlier versions as they were, so the eval harness compares like with like', () => {
    const withHistory = { ...firstFailure, similarPast: [{ summary: 'a', resolution: 'b' }] }
    for (const version of ['v1', 'v2']) {
      expect(buildRcaRequest({ ...firstFailure, promptVersion: version }).system).toBe(
        RCA_PROMPT_VERSIONS[version],
      )
      expect(buildRcaRequest({ ...withHistory, promptVersion: version }).system).toBe(
        RCA_PROMPT_VERSIONS[version],
      )
    }
  })

  it('sends the active version and stamps it on the outcome', async () => {
    const provider = fakeProvider(
      '{"summary":"s","likelyCause":"c","suggestedAction":"a","confidence":0.4}',
    )
    const outcome = await analyzeFailure(provider, firstFailure)
    const request = (provider.complete as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]

    expect(outcome?.promptVersion).toBe(ACTIVE_RCA_PROMPT_VERSION)
    expect(request.system).toBe(buildRcaRequest(firstFailure).system)
  })

  it("passes the caller's signal on to the provider", async () => {
    const provider = fakeProvider(
      '{"summary":"s","likelyCause":"c","suggestedAction":"a","confidence":0.4}',
    )
    const caller = new AbortController()
    await analyzeFailure(provider, firstFailure, { signal: caller.signal })

    expect((provider.complete as ReturnType<typeof vi.fn>).mock.calls[0]?.[0].signal).toBe(
      caller.signal,
    )
  })
})

describe('telling the model what the evidence is', () => {
  const failure = {
    testTitle: 'shows only completed tasks',
    suite: 'filters',
    filePath: 'filters.kt',
    error: { type: null, message: 'RootViewWithoutFocusException' },
    failedAt: new Date('2026-11-21T10:36:00Z'),
  }
  const prior = { summary: 'a window held the focus', resolution: 'wake the device' }

  it('calls a failure of the same run that, and not an earlier one', () => {
    const { system, prompt } = buildRcaRequest({
      ...failure,
      similarPast: [{ ...prior, sameRun: true, failedAt: failure.failedAt }],
    })

    expect(prompt).toContain('Other failures in the same run (1):')
    expect(prompt).not.toMatch(/earlier|other runs|Resolution/i)
    expect(system).toContain('they are not a recurrence')
    expect(system).not.toContain('other runs of the same project')
  })

  it.each([
    ['2026-11-21T10:10:00Z', 'within an hour of this one'],
    ['2026-11-21T07:36:00Z', '3 hours before this one'],
    ['2026-11-13T10:36:00Z', '8 days before this one'],
    ['2026-12-05T10:36:00Z', '14 days after this one'],
  ])('says how far away a failure of another run is: %s', (failedAt, distance) => {
    const { system, prompt } = buildRcaRequest({
      ...failure,
      similarPast: [{ ...prior, sameRun: false, failedAt: new Date(failedAt) }],
    })

    expect(prompt).toContain('Failures in other runs of this project (1):')
    expect(prompt).toContain(`1. Failed ${distance}. Analysis: a window held the focus`)
    expect(system).toContain('Whether anyone followed their advice is unknown')
    expect(system).not.toContain('in the same run')
  })

  it('does not guess the distance when a date is missing', () => {
    expect(buildRcaPrompt({ ...failure, similarPast: [prior] })).toContain(
      'Failed at an unknown time.',
    )
  })

  it('shows how the test did before, and only then says how to weigh it', () => {
    const record = { passed: 56, flaky: 1, failed: 2, last: 'pass' as const }
    const { system, prompt } = buildRcaRequest({ ...failure, record })

    expect(prompt).toContain(
      'Runs before this one (the last 59): passed 56, passed on a retry 1, failed 2. ' +
        'The latest of them passed.',
    )
    expect(system).toContain('claim nothing about how often it fails that the record contradicts')
    expect(buildRcaRequest(failure).system).toBe(RCA_PROMPT_VERSIONS.v1)
  })

  it('asks the earlier versions exactly as before, whatever evidence there is', () => {
    const evidence = {
      ...failure,
      record: { passed: 5, flaky: 0, failed: 1, last: 'pass' as const },
      similarPast: [{ ...prior, sameRun: true, failedAt: failure.failedAt }],
    }
    for (const promptVersion of ['v1', 'v2', 'v3']) {
      const { prompt } = buildRcaRequest({ ...evidence, promptVersion })
      expect(prompt).toContain(
        [
          'Earlier failures in this project (1), most recent first:',
          '1. Cause: a window held the focus',
          '   Resolution: wake the device',
        ].join('\n'),
      )
      expect(prompt).not.toContain('Runs before this one')
    }
  })
})
