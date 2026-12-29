import { z } from 'zod'

import { type LlmProvider, type LlmRequest, LlmRequestError, type LlmResult } from '../provider'
import { scrubText } from '../scrub'
import { DEFAULT_TEMPERATURE, requestSignal } from './request'

export const DEFAULT_OPENAI_ENDPOINT = 'https://api.openai.com/v1'
export const DEFAULT_OPENAI_TIMEOUT_MS = 30_000
const ERROR_DETAIL_LENGTH = 300

export interface OpenAiCompatibleProviderOptions {
  model: string
  endpoint?: string
  apiKey?: string
  maxTokens?: number
  timeoutMs?: number
  temperature?: number
  fetchImpl?: typeof fetch
}

const chatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }) })),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().optional(),
      completion_tokens: z.number().int().nonnegative().optional(),
    })
    .nullish(),
})

const errorDetail = async (response: Response): Promise<string> => {
  try {
    const text = (await response.text()).trim()
    return text ? `: ${scrubText(text.slice(0, ERROR_DETAIL_LENGTH))}` : ''
  } catch {
    return ''
  }
}

const trimTrailingSlashes = (value: string): string => {
  let end = value.length
  while (end > 0 && value[end - 1] === '/') end -= 1
  return value.slice(0, end)
}

export const createOpenAiCompatibleProvider = (
  options: OpenAiCompatibleProviderOptions,
): LlmProvider => {
  const model = options.model
  const endpoint = trimTrailingSlashes(options.endpoint ?? DEFAULT_OPENAI_ENDPOINT)
  const timeoutMs = options.timeoutMs ?? DEFAULT_OPENAI_TIMEOUT_MS
  const temperature = options.temperature ?? DEFAULT_TEMPERATURE
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  return {
    name: 'openai',
    model,
    temperature,
    async complete(request: LlmRequest): Promise<LlmResult> {
      const response = await fetchImpl(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
        },
        signal: requestSignal(timeoutMs, request.signal),
        body: JSON.stringify({
          model,
          max_tokens: request.maxTokens ?? options.maxTokens ?? 1024,
          temperature,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.prompt },
          ],
        }),
      })

      if (!response.ok) {
        throw new LlmRequestError(
          `openai-compatible request failed with status ${response.status}${await errorDetail(response)}`,
          response.status,
        )
      }

      const parsed = chatCompletionSchema.safeParse(await response.json())
      if (!parsed.success) {
        throw new Error('openai-compatible response is not a chat completion')
      }

      return {
        text: parsed.data.choices[0]?.message.content ?? '',
        inputTokens: parsed.data.usage?.prompt_tokens ?? 0,
        outputTokens: parsed.data.usage?.completion_tokens ?? 0,
      }
    },
  }
}
