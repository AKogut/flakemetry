import { reasonOf, Requests } from '@flakemetry/sdk'

export interface ServerRequest {
  endpoint: string
  path: string
  token: string
  query?: Record<string, string | undefined>
  json?: unknown
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export interface NoAnswer {
  ok: false
  why: 'wrong endpoint' | 'silent' | 'unreachable'
  reason: string
  hint?: string
}

export const NOT_FROM_FLAKEMETRY = {
  reason: 'the answer did not come from Flakemetry',
  hint: 'check FLAKEMETRY_ENDPOINT, a proxy or a login page may answer in its place',
}

export const WRONG_ENDPOINT = {
  reason: 'the endpoint is not an http or https address',
  hint: 'write it in full, as in https://flakemetry.example.com',
}

export const addressOf = (
  endpoint: string,
  path: string,
  query: ServerRequest['query'] = {},
): string | null => {
  if (!URL.canParse(endpoint)) return null
  const url = new URL(endpoint)
  if (!/^https?:$/.test(url.protocol)) return null
  url.pathname = `${url.pathname.replace(/(?<!\/)\/+$/, '')}${path}`
  url.search = ''
  url.hash = ''
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, value)
  }
  return url.toString()
}

export const askServer = async <T>(
  request: ServerRequest,
  read: (response: Response) => Promise<T>,
): Promise<T | NoAnswer> => {
  const url = addressOf(request.endpoint, request.path, request.query)
  if (!url) return { ok: false, why: 'wrong endpoint', ...WRONG_ENDPOINT }

  const { token, json, timeoutMs, fetchImpl } = request
  const authorization = `Bearer ${token}`
  const init: RequestInit =
    json === undefined
      ? { headers: { authorization } }
      : {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify(json),
        }
  try {
    return await new Requests({ timeoutMs, fetchImpl }).send(url, init, read)
  } catch (error) {
    const isSilent = error instanceof Error && error.name === 'OutOfTime'
    return { ok: false, why: isSilent ? 'silent' : 'unreachable', reason: reasonOf(error) }
  }
}

export const readAnswer = async (response: Response): Promise<Record<string, unknown> | null> => {
  const text = await response.text()
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' ? (value as Record<string, unknown> | null) : null
  } catch {
    return null
  }
}
