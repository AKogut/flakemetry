import { describe, expect, it, vi } from 'vitest'

import type { LlmProvider } from '../provider'
import { createOllamaProvider, createOpenAiCompatibleProvider, resolveProvider } from '../providers'

const stub = (name: string): LlmProvider => ({ name, model: 'm', complete: vi.fn() })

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
})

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

  it('trims any run of trailing slashes in time linear in the endpoint', async () => {
    const fetchImpl = answering(200, COMPLETION)
    const endpoint = `http://host${'/'.repeat(200_000)}v1${'/'.repeat(5)}`
    const started = performance.now()
    const provider = createOpenAiCompatibleProvider({ model: 'm', endpoint, fetchImpl })
    const elapsed = performance.now() - started

    await provider.complete({ system: 's', prompt: 'p' })
    expect(callOf(fetchImpl)[0].endsWith('/v1/chat/completions')).toBe(true)
    expect(elapsed).toBeLessThan(250)
  })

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
})
