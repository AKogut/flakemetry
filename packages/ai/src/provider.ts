export interface LlmRequest {
  system: string
  prompt: string
  maxTokens?: number
  signal?: AbortSignal
}

export interface LlmResult {
  text: string
  inputTokens: number
  outputTokens: number
}

export interface LlmProvider {
  readonly name: string
  readonly model: string
  readonly temperature?: number
  complete(request: LlmRequest): Promise<LlmResult>
}

export class LlmRequestError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'LlmRequestError'
    this.status = status
  }
}

const REFUSAL_STATUSES: readonly unknown[] = [400, 413, 422]

export const isRefusedRequest = (error: unknown): boolean =>
  REFUSAL_STATUSES.includes((error as { status?: unknown } | null | undefined)?.status)
