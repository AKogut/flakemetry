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
