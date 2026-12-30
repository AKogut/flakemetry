import { isIP } from 'node:net'

import { type LlmProvider, type LlmRequest, LlmRequestError, type LlmResult } from '../provider'
import { DEFAULT_TEMPERATURE, requestSignal } from './request'

export const DEFAULT_OLLAMA_MODEL = 'llama3.1'
export const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434'
export const DEFAULT_OLLAMA_TIMEOUT_MS = 120_000
export const OLLAMA_SEED = 1

const OLLAMA_PORT = '11434'
const LOOPBACK = '127.0.0.1'
const UNSPECIFIED_HOSTS = new Set(['', '0.0.0.0', '::'])

export interface OllamaProviderOptions {
  endpoint?: string
  model?: string
  maxTokens?: number
  timeoutMs?: number
  temperature?: number
  fetchImpl?: typeof fetch
}

interface OllamaChatResponse {
  message?: { content?: string }
  prompt_eval_count?: number
  eval_count?: number
}

const trimTrailingSlashes = (value: string): string => {
  let end = value.length
  while (end > 0 && value[end - 1] === '/') end -= 1
  return value.slice(0, end)
}

const trimQuotes = (value: string): string => {
  let start = 0
  let end = value.length
  while (start < end && (value[start] === '"' || value[start] === "'")) start += 1
  while (end > start && (value[end - 1] === '"' || value[end - 1] === "'")) end -= 1
  return value.slice(start, end)
}

const trimBrackets = (value: string): string => {
  let start = 0
  let end = value.length
  while (start < end && (value[start] === '[' || value[start] === ']')) start += 1
  while (end > start && (value[end - 1] === '[' || value[end - 1] === ']')) end -= 1
  return value.slice(start, end)
}

const splitHostPort = (hostport: string): [string, string] | null => {
  if (hostport.startsWith('[')) {
    const close = hostport.indexOf(']')
    if (close < 0 || hostport[close + 1] !== ':') return null
    const port = hostport.slice(close + 2)
    return port.includes(':') ? null : [hostport.slice(1, close), port]
  }
  const colon = hostport.indexOf(':')
  if (colon < 0 || colon !== hostport.lastIndexOf(':')) return null
  return [hostport.slice(0, colon), hostport.slice(colon + 1)]
}

const isPort = (value: string): boolean => /^\d{1,5}$/.test(value) && Number(value) <= 65_535

export const resolveOllamaHost = (value: string | undefined): string => {
  const raw = trimQuotes((value ?? '').trim()).trim()
  if (raw === '') return DEFAULT_OLLAMA_ENDPOINT
  const separator = raw.indexOf('://')
  let scheme = 'http'
  let rest = raw
  let defaultPort = OLLAMA_PORT
  if (separator < 0) {
    if (raw === 'ollama.com') {
      scheme = 'https'
      rest = 'ollama.com:443'
    }
  } else {
    scheme = raw.slice(0, separator)
    rest = raw.slice(separator + 3)
    if (scheme === 'http') defaultPort = '80'
    if (scheme === 'https') defaultPort = '443'
  }

  const slash = rest.indexOf('/')
  const hostport = slash < 0 ? rest : rest.slice(0, slash)
  const path = slash < 0 ? '' : rest.slice(slash + 1)

  const split = splitHostPort(hostport)
  let host = LOOPBACK
  let port = defaultPort
  if (split) {
    host = split[0]
    port = split[1]
  } else if (isIP(trimBrackets(hostport))) {
    host = trimBrackets(hostport)
  } else if (hostport !== '') {
    host = hostport
  }
  if (!isPort(port)) port = defaultPort
  if (UNSPECIFIED_HOSTS.has(host)) host = LOOPBACK

  const authority = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
  return `${scheme}://${authority}${path ? `/${path}` : ''}`
}

export const createOllamaProvider = (options: OllamaProviderOptions = {}): LlmProvider => {
  const model = options.model ?? DEFAULT_OLLAMA_MODEL
  const endpoint = trimTrailingSlashes(resolveOllamaHost(options.endpoint))
  const timeoutMs = options.timeoutMs ?? DEFAULT_OLLAMA_TIMEOUT_MS
  const temperature = options.temperature ?? DEFAULT_TEMPERATURE
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  return {
    name: 'ollama',
    model,
    temperature,
    async complete(request: LlmRequest): Promise<LlmResult> {
      const response = await fetchImpl(`${endpoint}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: requestSignal(timeoutMs, request.signal),
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          options: {
            num_predict: request.maxTokens ?? options.maxTokens ?? 1024,
            temperature,
            seed: OLLAMA_SEED,
          },
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.prompt },
          ],
        }),
      })

      if (!response.ok) {
        throw new LlmRequestError(
          `ollama request failed with status ${response.status}`,
          response.status,
        )
      }

      const body = (await response.json()) as OllamaChatResponse
      return {
        text: body.message?.content ?? '',
        inputTokens: body.prompt_eval_count ?? 0,
        outputTokens: body.eval_count ?? 0,
      }
    },
  }
}
