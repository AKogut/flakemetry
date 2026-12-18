import { withoutSecret } from './guard'
import { readShortBody } from './refusal'

export const DEFAULT_TIMEOUT_MS = 30_000
export const DEFAULT_BUDGET_MS = 300_000

const MEGABYTE = 1024 * 1024
const MS_PER_MEGABYTE = 1_000
const MAX_TIMER_MS = 2 ** 31 - 1

const inSeconds = (ms: number): string => `${ms / 1000} s`

const megabytesOf = (body: RequestInit['body']): number => {
  const bytes =
    typeof body === 'string'
      ? Buffer.byteLength(body)
      : body instanceof Uint8Array
        ? body.byteLength
        : 0
  return Math.floor(bytes / MEGABYTE)
}

const withoutCredentials = (error: unknown, { headers }: RequestInit): unknown => {
  if (!(error instanceof Error)) return error
  const { authorization = '' } = (headers ?? {}) as Record<string, string>
  const message = withoutSecret(error.message, authorization.replace(/^Bearer /, ''))
  return message === error.message ? error : new TypeError(message)
}

export class OutOfTime extends Error {
  override readonly name = 'OutOfTime'
}

export interface RequestsOptions {
  timeoutMs?: number
  budgetMs?: number
  fetchImpl?: typeof fetch
}

export class Requests {
  readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly silent = new Map<string, OutOfTime>()
  private endsAt: number
  private spent: string

  constructor(options: RequestsOptions = {}) {
    const budgetMs = options.budgetMs ?? Infinity
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.endsAt = performance.now() + budgetMs
    this.spent = `the delivery budget of ${inSeconds(budgetMs)} is spent`
  }

  get leftMs(): number {
    return this.endsAt - performance.now()
  }

  half(): Requests {
    const { timeoutMs, fetchImpl } = this
    const half = new Requests({ timeoutMs, fetchImpl })
    half.endsAt = performance.now() + this.leftMs / 2
    half.spent = `half of ${this.spent}`
    return half
  }

  assertTimeFor(url: string): void {
    const silent = this.silent.get(new URL(url).origin)
    if (silent) throw silent
    if (this.leftMs <= 0) throw new OutOfTime(this.spent)
  }

  async send<T>(
    url: string,
    init: RequestInit,
    read: (response: Response) => T | Promise<T>,
  ): Promise<T> {
    this.assertTimeFor(url)
    const { leftMs } = this
    const allowedMs = this.timeoutMs + megabytesOf(init.body) * MS_PER_MEGABYTE
    const signal = AbortSignal.timeout(Math.ceil(Math.min(allowedMs, leftMs, MAX_TIMER_MS)))
    try {
      const response = await this.fetchImpl(url, { ...init, signal })
      try {
        return await read(response)
      } finally {
        if (response.body && !response.bodyUsed) {
          await (response.ok ? response.arrayBuffer() : readShortBody(response))
        }
      }
    } catch (error) {
      if (!signal.aborted) throw withoutCredentials(error, init)
      if (leftMs <= allowedMs) throw new OutOfTime(this.spent)
      const { origin } = new URL(url)
      const unanswered = new OutOfTime(`no answer from ${origin} in ${inSeconds(allowedMs)}`)
      this.silent.set(origin, unanswered)
      throw unanswered
    }
  }
}
