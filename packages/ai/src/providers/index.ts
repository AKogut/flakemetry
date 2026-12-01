import type { LlmProvider } from '../provider'
import { type ClaudeProviderOptions, createClaudeProvider } from './claude'
import { createOllamaProvider, type OllamaProviderOptions } from './ollama'
import { createOpenAiCompatibleProvider, type OpenAiCompatibleProviderOptions } from './openai'
import { parseTemperature } from './request'

export * from './claude'
export * from './ollama'
export * from './openai'
export * from './request'

export interface ResolveProviderDeps {
  createClaude?: (options: ClaudeProviderOptions) => LlmProvider
  createOllama?: (options: OllamaProviderOptions) => LlmProvider
  createOpenAi?: (options: OpenAiCompatibleProviderOptions) => LlmProvider
}

const CLAUDE_NAMES = new Set(['claude', 'anthropic'])

export const resolveProvider = (
  env: Record<string, string | undefined>,
  deps: ResolveProviderDeps = {},
): LlmProvider | null => {
  const makeClaude = deps.createClaude ?? createClaudeProvider
  const makeOllama = deps.createOllama ?? createOllamaProvider
  const makeOpenAi = deps.createOpenAi ?? createOpenAiCompatibleProvider
  const selected = (env.FLAKEMETRY_AI_PROVIDER ?? '').trim().toLowerCase()
  const apiKey = env.FLAKEMETRY_AI_API_KEY || env.ANTHROPIC_API_KEY
  const model = env.FLAKEMETRY_AI_MODEL || undefined
  const endpoint = env.FLAKEMETRY_AI_ENDPOINT || undefined
  const rawTimeout = Number(env.FLAKEMETRY_AI_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : undefined
  const temperature = parseTemperature(env.FLAKEMETRY_AI_TEMPERATURE)

  if (selected === 'ollama') {
    return makeOllama({
      endpoint: endpoint || env.OLLAMA_HOST || undefined,
      model,
      timeoutMs,
      temperature,
    })
  }

  if (selected === 'openai') {
    if (!model) return null
    return makeOpenAi({
      model,
      endpoint,
      apiKey: env.FLAKEMETRY_AI_API_KEY || undefined,
      timeoutMs,
      temperature,
    })
  }

  if (CLAUDE_NAMES.has(selected) || (selected === '' && apiKey)) {
    if (!apiKey) return null
    return makeClaude({ apiKey, model, timeoutMs })
  }

  return null
}
