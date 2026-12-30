import Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it, vi } from 'vitest'

import { isRefusedRequest, type LlmProvider } from '../provider'
import {
  createClaudeProvider,
  createOllamaProvider,
  createOpenAiCompatibleProvider,
  DEFAULT_TEMPERATURE,
  OLLAMA_SEED,
  parseTemperature,
  resolveOllamaHost,
  resolveProvider,
  THINKING_TOKENS,
} from '../providers'
import { analyzeFailure } from '../rca'

const stub = (name: string): LlmProvider => ({ name, model: 'm', complete: vi.fn() })

type FetchCall = [string, { body: string; headers: Record<string, string>; signal: AbortSignal }]

const answering = (status: number, body: unknown) =>
  vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  })) as unknown as typeof fetch

const callOf = (fetchImpl: typeof fetch): FetchCall =>
  (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as FetchCall

describe('the status of a request that failed', () => {
  const providers: [string, (fetchImpl: typeof fetch) => LlmProvider][] = [
    ['ollama', (fetchImpl) => createOllamaProvider({ fetchImpl })],
    ['openai', (fetchImpl) => createOpenAiCompatibleProvider({ model: 'm', fetchImpl })],
    [
      'claude',
      (fetchImpl) =>
        createClaudeProvider({
          client: new Anthropic({ apiKey: 'test', fetch: fetchImpl, maxRetries: 0 }),
        }),
    ],
  ]
  const errorOf = (provider: LlmProvider): Promise<unknown> =>
    provider.complete({ system: 's', prompt: 'p' }).then(
      () => null,
      (error: unknown) => error,
    )

  it.each(providers)(
    '%s tells a refused request from a provider that is down',
    async (_name, create) => {
      const refusedWith = async (status: number): Promise<boolean> => {
        const body = JSON.stringify({ error: { message: 'no' } })
        const error = await errorOf(
          create((async () => new Response(body, { status })) as typeof fetch),
        )
        expect(error).toMatchObject({ status })
        return isRefusedRequest(error)
      }

      for (const status of [400, 413, 422]) expect(await refusedWith(status)).toBe(true)
      for (const status of [401, 403, 404, 408, 429, 500, 503, 529]) {
        expect(await refusedWith(status)).toBe(false)
      }
    },
  )

  it.each(providers)('%s does not take a lost connection for a refusal', async (_name, create) => {
    const error = await errorOf(
      create((async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch),
    )

    expect(error).toBeInstanceOf(Error)
    expect(isRefusedRequest(error)).toBe(false)
  })
})

describe('createOllamaProvider', () => {
  it('posts a chat request and maps content and token counts', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        message: { content: '{"ok":true}' },
        prompt_eval_count: 55,
        eval_count: 12,
      }),
    })) as unknown as typeof fetch

    const provider = createOllamaProvider({ endpoint: 'http://ollama:11434/', fetchImpl })
    const result = await provider.complete({ system: 'sys', prompt: 'why did it fail?' })

    expect(result).toEqual({ text: '{"ok":true}', inputTokens: 55, outputTokens: 12 })
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { body: string },
    ]
    expect(call[0]).toBe('http://ollama:11434/api/chat')
    expect(JSON.parse(call[1].body).messages[1].content).toBe('why did it fail?')
  })

  it('throws on a non-ok response', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 500 })) as unknown as typeof fetch
    await expect(
      createOllamaProvider({ fetchImpl }).complete({ system: 's', prompt: 'p' }),
    ).rejects.toThrow('500')
  })

  it("asks for greedy, seeded sampling instead of Ollama's default of 0.8", async () => {
    const fetchImpl = answering(200, { message: { content: '{}' } })
    await createOllamaProvider({ fetchImpl }).complete({ system: 's', prompt: 'p' })

    expect(JSON.parse(callOf(fetchImpl)[1].body).options).toEqual({
      num_predict: 1024,
      temperature: DEFAULT_TEMPERATURE,
      seed: OLLAMA_SEED,
    })
    expect(DEFAULT_TEMPERATURE).toBe(0)
  })

  it('sends the configured temperature and keeps the seed', async () => {
    const fetchImpl = answering(200, { message: { content: '{}' } })
    const provider = createOllamaProvider({ temperature: 0.4, fetchImpl })
    await provider.complete({ system: 's', prompt: 'p' })

    expect(provider.temperature).toBe(0.4)
    expect(JSON.parse(callOf(fetchImpl)[1].body).options).toMatchObject({
      temperature: 0.4,
      seed: OLLAMA_SEED,
    })
  })

  it('gives up when the caller aborts, before its own timeout', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason))
        }),
    ) as unknown as typeof fetch
    const caller = new AbortController()
    const pending = createOllamaProvider({ timeoutMs: 60_000, fetchImpl }).complete({
      system: 's',
      prompt: 'p',
      signal: caller.signal,
    })
    caller.abort(new Error('the lease is running out'))

    await expect(pending).rejects.toThrow('the lease is running out')
  })

  it('answers the same failure the same way every time when the model samples as Ollama does', async () => {
    const answers = [
      { summary: 'The API answered 201', likelyCause: 'Created', suggestedAction: 'Expect 201' },
      { summary: 'The server failed', likelyCause: 'A 500', suggestedAction: 'Fix the server' },
      { summary: 'The test is wrong', likelyCause: 'Bad data', suggestedAction: 'Adjust the test' },
      { summary: 'A flaky network', likelyCause: 'Timeout', suggestedAction: 'Retry' },
    ]
    const ollamaStandIn = vi.fn(async (_url: string, init: { body: string }) => {
      const options = JSON.parse(init.body).options as { temperature?: number; seed?: number }
      const temperature = options.temperature ?? 0.8
      const seed = options.seed ?? -1
      let state = seed === -1 ? Math.floor(Math.random() * 2 ** 31) : seed
      const next = (): number => {
        state = (state * 1_103_515_245 + 12_345) % 2 ** 31
        return state / 2 ** 31
      }
      const pick = temperature === 0 ? 0 : Math.floor(next() * answers.length)
      return {
        ok: true,
        json: async () => ({
          message: { content: JSON.stringify({ ...answers[pick], confidence: 0.6 }) },
        }),
      }
    }) as unknown as typeof fetch

    const provider = createOllamaProvider({ fetchImpl: ollamaStandIn })
    const failure = {
      testTitle: 'room case: minimum accepted price',
      suite: 'tests/data-driven/rooms.data.test.ts',
      filePath: 'tests/data-driven/rooms.data.test.ts',
      error: { type: 'AssertionError', message: 'expected 201 to be 200', stack: null },
    }
    const runs = await Promise.all(
      Array.from({ length: 8 }, () => analyzeFailure(provider, failure)),
    )

    expect(new Set(runs.map((run) => JSON.stringify(run?.analysis))).size).toBe(1)
  })
})

describe('resolveOllamaHost', () => {
  it.each([
    [undefined, 'http://127.0.0.1:11434'],
    ['', 'http://127.0.0.1:11434'],
    ['127.0.0.1:11434', 'http://127.0.0.1:11434'],
    ['0.0.0.0', 'http://127.0.0.1:11434'],
    ['0.0.0.0:11434', 'http://127.0.0.1:11434'],
    [':11434', 'http://127.0.0.1:11434'],
    [':8080', 'http://127.0.0.1:8080'],
    ['ollama', 'http://ollama:11434'],
    ['ollama:8080', 'http://ollama:8080'],
    ['ollama:port', 'http://ollama:11434'],
    [' "127.0.0.1:11434" ', 'http://127.0.0.1:11434'],
    ["'ollama:11434'", 'http://ollama:11434'],
    ['::1', 'http://[::1]:11434'],
    ['[::1]:11500', 'http://[::1]:11500'],
    ['[::]:11434', 'http://127.0.0.1:11434'],
    ['http://ollama:11434', 'http://ollama:11434'],
    ['http://ollama', 'http://ollama:80'],
    ['https://models.example.com', 'https://models.example.com:443'],
    ['https://proxy.example.com/ollama', 'https://proxy.example.com:443/ollama'],
    ['ollama.com', 'https://ollama.com:443'],
  ])('reads %j as %s', (value, expected) => {
    expect(resolveOllamaHost(value)).toBe(expected)
    expect(() => new URL(`${expected}/api/chat`)).not.toThrow()
  })

  it("reaches the server OLLAMA_HOST names in Ollama's own format", async () => {
    const fetchImpl = answering(200, { message: { content: '{}' } })
    const provider = resolveProvider(
      { FLAKEMETRY_AI_PROVIDER: 'ollama', OLLAMA_HOST: '127.0.0.1:11434' },
      { createOllama: (options) => createOllamaProvider({ ...options, fetchImpl }) },
    )

    await provider?.complete({ system: 's', prompt: 'p' })
    expect(callOf(fetchImpl)[0]).toBe('http://127.0.0.1:11434/api/chat')
  })
})

describe('parseTemperature', () => {
  it.each([
    ['0', 0],
    ['0.2', 0.2],
    [' 1 ', 1],
    ['2', 2],
  ])('takes %j', (raw, expected) => {
    expect(parseTemperature(raw)).toBe(expected)
  })

  it.each([undefined, '', '  ', '-0.1', '2.5', 'warm', 'NaN', 'Infinity'])(
    'ignores %j, so the default applies',
    (raw) => {
      expect(parseTemperature(raw)).toBeUndefined()
    },
  )
})

describe('createClaudeProvider', () => {
  it('sends no sampling parameter, since the API version this SDK speaks refuses them', async () => {
    const create = vi.fn(async () => ({
      content: [{ type: 'text', text: '{"ok":true}' }],
      usage: { input_tokens: 7, output_tokens: 3 },
    }))
    const client = { messages: { create } } as unknown as Anthropic
    const caller = new AbortController()

    const result = await createClaudeProvider({ client, timeoutMs: 5_000 }).complete({
      system: 'sys',
      prompt: 'why did it fail?',
      signal: caller.signal,
    })

    expect(result).toEqual({ text: '{"ok":true}', inputTokens: 7, outputTokens: 3 })
    const [body, options] = create.mock.calls[0] as unknown as [
      Record<string, unknown>,
      { timeout: number; signal: AbortSignal },
    ]
    expect(body).not.toHaveProperty('temperature')
    expect(body).not.toHaveProperty('top_p')
    expect(body).not.toHaveProperty('top_k')
    expect(options).toEqual({ timeout: 5_000, signal: caller.signal })
  })

  it('leaves room to think on top of the answer, since one limit covers both', async () => {
    const create = vi.fn(async () => ({
      content: [{ type: 'text', text: '{"ok":true}' }],
      usage: { input_tokens: 7, output_tokens: 3 },
    }))
    const client = { messages: { create } } as unknown as Anthropic

    await createClaudeProvider({ client }).complete({ system: 's', prompt: 'p', maxTokens: 300 })
    await createClaudeProvider({ client }).complete({ system: 's', prompt: 'p' })

    const limits = (create.mock.calls as unknown as [{ max_tokens: number }][]).map(
      ([body]) => body.max_tokens,
    )
    expect(limits).toEqual([300 + THINKING_TOKENS, 1024 + THINKING_TOKENS])
  })
})

const COMPLETION = {
  id: 'chatcmpl-1',
  object: 'chat.completion',
  choices: [{ index: 0, message: { role: 'assistant', content: '{"ok":true}' } }],
  usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
}

describe('createOpenAiCompatibleProvider', () => {
  it('posts a chat completion and maps content and token counts', async () => {
    const fetchImpl = answering(200, COMPLETION)
    const provider = createOpenAiCompatibleProvider({
      model: 'qwen2.5-7b-instruct',
      endpoint: 'http://vllm:8000/v1/',
      apiKey: 'sk-local',
      fetchImpl,
    })

    const result = await provider.complete({ system: 'sys', prompt: 'why did it fail?' })

    expect(result).toEqual({ text: '{"ok":true}', inputTokens: 120, outputTokens: 30 })
    expect(provider).toMatchObject({ name: 'openai', model: 'qwen2.5-7b-instruct' })
    const [url, init] = callOf(fetchImpl)
    expect(url).toBe('http://vllm:8000/v1/chat/completions')
    expect(init.headers.authorization).toBe('Bearer sk-local')
    expect(JSON.parse(init.body)).toEqual({
      model: 'qwen2.5-7b-instruct',
      max_tokens: 1024,
      temperature: 0,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'why did it fail?' },
      ],
    })
  })

  it('talks to OpenAI unless told otherwise, and sends no credential it was not given', async () => {
    const fetchImpl = answering(200, COMPLETION)
    await createOpenAiCompatibleProvider({ model: 'gpt-4.1-mini', fetchImpl }).complete({
      system: 's',
      prompt: 'p',
      maxTokens: 300,
    })

    const [url, init] = callOf(fetchImpl)
    expect(url).toBe('https://api.openai.com/v1/chat/completions')
    expect(init.headers).not.toHaveProperty('authorization')
    expect(JSON.parse(init.body).max_tokens).toBe(300)
  })

  it('sends the configured temperature', async () => {
    const fetchImpl = answering(200, COMPLETION)
    const provider = createOpenAiCompatibleProvider({ model: 'm', temperature: 1.2, fetchImpl })
    await provider.complete({ system: 's', prompt: 'p' })

    expect(provider.temperature).toBe(1.2)
    expect(JSON.parse(callOf(fetchImpl)[1].body).temperature).toBe(1.2)
  })

  it('trims any run of trailing slashes in time linear in the endpoint', async () => {
    const fetchImpl = answering(200, COMPLETION)
    const endpoint = `http://host${'/'.repeat(200_000)}v1${'/'.repeat(5)}`
    const started = performance.now()
    const provider = createOpenAiCompatibleProvider({ model: 'm', endpoint, fetchImpl })
    const elapsed = performance.now() - started

    await provider.complete({ system: 's', prompt: 'p' })
    expect(callOf(fetchImpl)[0].endsWith('/v1/chat/completions')).toBe(true)
    expect(elapsed).toBeLessThan(250)
  }, 5_000)

  it('counts no tokens when the server reports no usage', async () => {
    const fetchImpl = answering(200, { choices: [{ message: { content: null } }] })
    const result = await createOpenAiCompatibleProvider({ model: 'm', fetchImpl }).complete({
      system: 's',
      prompt: 'p',
    })

    expect(result).toEqual({ text: '', inputTokens: 0, outputTokens: 0 })
  })

  it('names the status and what the server said, scrubbed of credentials', async () => {
    const fetchImpl = answering(401, {
      error: { message: 'Incorrect API key provided: Bearer sk-abcdefghijklmnopqrstuvwxyz123456' },
    })

    const failure = createOpenAiCompatibleProvider({ model: 'm', fetchImpl }).complete({
      system: 's',
      prompt: 'p',
    })

    await expect(failure).rejects.toThrow('status 401')
    await expect(failure).rejects.toThrow('Incorrect API key provided')
    await expect(failure).rejects.not.toThrow('sk-abcdefghijklmnopqrstuvwxyz123456')
  })

  it('counts the tokens of a completion without a choice', async () => {
    const fetchImpl = answering(200, {
      choices: [],
      usage: { prompt_tokens: 900, completion_tokens: 100 },
    })

    expect(
      await createOpenAiCompatibleProvider({ model: 'm', fetchImpl }).complete({
        system: 's',
        prompt: 'p',
      }),
    ).toEqual({ text: '', inputTokens: 900, outputTokens: 100 })
  })

  it('refuses a body that is not a chat completion', async () => {
    const fetchImpl = answering(200, { message: { content: '{"ok":true}' } })

    await expect(
      createOpenAiCompatibleProvider({ model: 'm', fetchImpl }).complete({
        system: 's',
        prompt: 'p',
      }),
    ).rejects.toThrow('not a chat completion')
  })

  it('gives up when the server does not answer in time', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason))
        }),
    ) as unknown as typeof fetch

    await expect(
      createOpenAiCompatibleProvider({ model: 'm', timeoutMs: 20, fetchImpl }).complete({
        system: 's',
        prompt: 'p',
      }),
    ).rejects.toThrow(/timeout|aborted/i)
  })
})

describe('resolveProvider', () => {
  const deps = {
    createClaude: vi.fn(() => stub('claude')),
    createOllama: vi.fn(() => stub('ollama')),
    createOpenAi: vi.fn(() => stub('openai')),
  }

  it('returns null when nothing is configured', () => {
    expect(resolveProvider({}, deps)).toBeNull()
  })

  it('defaults to claude when an API key is present', () => {
    expect(resolveProvider({ ANTHROPIC_API_KEY: 'sk-x' }, deps)?.name).toBe('claude')
    expect(deps.createClaude).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'sk-x' }))
  })

  it('selects ollama explicitly without needing a key', () => {
    const provider = resolveProvider(
      { FLAKEMETRY_AI_PROVIDER: 'ollama', FLAKEMETRY_AI_ENDPOINT: 'http://host:11434' },
      deps,
    )
    expect(provider?.name).toBe('ollama')
    expect(deps.createOllama).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'http://host:11434' }),
    )
  })

  it('returns null when claude is selected but no key is available', () => {
    expect(resolveProvider({ FLAKEMETRY_AI_PROVIDER: 'claude' }, deps)).toBeNull()
  })

  it('takes anthropic, as the deployment examples spell it, for claude', () => {
    const provider = resolveProvider(
      { FLAKEMETRY_AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-ant' },
      deps,
    )
    expect(provider?.name).toBe('claude')
  })

  it('selects an OpenAI-compatible server with its model, endpoint and key', () => {
    const provider = resolveProvider(
      {
        FLAKEMETRY_AI_PROVIDER: 'openai',
        FLAKEMETRY_AI_MODEL: 'qwen2.5-7b-instruct',
        FLAKEMETRY_AI_ENDPOINT: 'http://lmstudio:1234/v1',
        FLAKEMETRY_AI_API_KEY: 'sk-local',
        FLAKEMETRY_AI_TIMEOUT_MS: '45000',
      },
      deps,
    )
    expect(provider?.name).toBe('openai')
    expect(deps.createOpenAi).toHaveBeenLastCalledWith({
      model: 'qwen2.5-7b-instruct',
      endpoint: 'http://lmstudio:1234/v1',
      apiKey: 'sk-local',
      timeoutMs: 45000,
    })
  })

  it('never sends the Anthropic key to an OpenAI-compatible server', () => {
    resolveProvider(
      { FLAKEMETRY_AI_PROVIDER: 'openai', FLAKEMETRY_AI_MODEL: 'm', ANTHROPIC_API_KEY: 'sk-ant' },
      deps,
    )
    expect(deps.createOpenAi).toHaveBeenLastCalledWith(
      expect.objectContaining({ apiKey: undefined }),
    )
  })

  it('returns null for an OpenAI-compatible server without a model, since none can be assumed', () => {
    expect(resolveProvider({ FLAKEMETRY_AI_PROVIDER: 'openai' }, deps)).toBeNull()
  })

  it('hands a valid FLAKEMETRY_AI_TEMPERATURE to Ollama and to an OpenAI-compatible server', () => {
    resolveProvider({ FLAKEMETRY_AI_PROVIDER: 'ollama', FLAKEMETRY_AI_TEMPERATURE: '0.3' }, deps)
    expect(deps.createOllama).toHaveBeenLastCalledWith(
      expect.objectContaining({ temperature: 0.3 }),
    )

    resolveProvider(
      {
        FLAKEMETRY_AI_PROVIDER: 'openai',
        FLAKEMETRY_AI_MODEL: 'm',
        FLAKEMETRY_AI_TEMPERATURE: '0.3',
      },
      deps,
    )
    expect(deps.createOpenAi).toHaveBeenLastCalledWith(
      expect.objectContaining({ temperature: 0.3 }),
    )
  })

  it('leaves the default temperature in charge when the setting is not a number from 0 to 2', () => {
    resolveProvider({ FLAKEMETRY_AI_PROVIDER: 'ollama', FLAKEMETRY_AI_TEMPERATURE: 'warm' }, deps)
    expect(deps.createOllama).toHaveBeenLastCalledWith(
      expect.objectContaining({ temperature: undefined }),
    )
  })

  it('gives Claude no temperature at all', () => {
    resolveProvider({ ANTHROPIC_API_KEY: 'sk-x', FLAKEMETRY_AI_TEMPERATURE: '0.3' }, deps)
    expect(deps.createClaude).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ temperature: expect.anything() }),
    )
  })
})
