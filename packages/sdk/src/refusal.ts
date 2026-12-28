import { OTLP_CONTENT_TYPES } from '@flakemetry/contracts'

import { reasonOf, withoutSecret } from './guard'

const MAX_BODY_BYTES = 1024 * 1024
const MAX_BODY_MS = 2_000

const alarm = (ms: number): { rang: Promise<null>; stop: () => void } => {
  let timer: NodeJS.Timeout
  const rang = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  return { rang, stop: () => clearTimeout(timer) }
}

export const readShortBody = async (response: Response): Promise<string | null> => {
  const reader = response.body?.getReader()
  if (!reader) return null
  const { rang, stop } = alarm(MAX_BODY_MS)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), rang])
      if (!next) return null
      if (next.done) return Buffer.concat(chunks).toString('utf8')
      chunks.push(next.value)
      size += next.value.byteLength
      if (size > MAX_BODY_BYTES) return null
    }
  } catch {
    return null
  } finally {
    stop()
    reader.cancel().catch(() => undefined)
  }
}

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

const parsed = (body: string | null): Record<string, unknown> => {
  const text = body ?? ''
  try {
    return recordOf(JSON.parse(text))
  } catch {
    return {
      error: /<Code>([^<]+)<\/Code>/.exec(text)?.[1],
      message: /<Message>([^<]+)<\/Message>/.exec(text)?.[1],
    }
  }
}

const joined = (...texts: unknown[]): string =>
  texts
    .map((text) => (typeof text === 'string' ? text.trim() : ''))
    .filter(Boolean)
    .join(': ')

const firstIssueOf = (issues: unknown): string => {
  if (!Array.isArray(issues)) return ''
  const { path, message } = recordOf(issues[0])
  const issue = joined(path, message)
  return issue && issues.length > 1 ? `${issue}, and ${issues.length - 1} more` : issue
}

const describe = async (what: string, response: Response, token: string): Promise<string> => {
  const { error, message, issues, partialSuccess } = parsed(await readShortBody(response))
  const explanation =
    joined(recordOf(partialSuccess).errorMessage) || joined(error, message, firstIssueOf(issues))
  return reasonOf(withoutSecret(joined(what, explanation), token))
}

export const describeRefusal = (response: Response, token: string): Promise<string> =>
  describe(`status ${response.status}`, response, token)

export const describeAnswer = (response: Response, token: string): Promise<string> =>
  describe(`the server answered ${response.status}`, response, token)

const mediaTypeOf = (response: Response): string =>
  (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()

const isExportResponse = (body: string): boolean => {
  try {
    const answer: unknown = JSON.parse(body)
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return false
    const fields = Object.keys(answer)
    return (
      fields.length === 0 || fields.includes('partialSuccess') || fields.includes('partial_success')
    )
  } catch {
    return false
  }
}

export const isFromOtlpEndpoint = (response: Response, body: string): boolean => {
  if (mediaTypeOf(response) === OTLP_CONTENT_TYPES.protobuf) return true
  return body.trim() === '' ? !response.redirected : isExportResponse(body)
}

export const describeStranger = (response: Response): string => {
  const what = [`status ${response.status}`, mediaTypeOf(response)].filter(Boolean).join(', ')
  const how = response.redirected ? ' after a redirect' : ''
  return reasonOf(`the answer did not come from an OTLP endpoint: ${what}${how}`)
}

export const describeRefusedPart = (body: string, token: string): string | null => {
  const { partialSuccess } = parsed(body)
  const { rejectedSpans, errorMessage } = recordOf(partialSuccess)
  const refused = Number(rejectedSpans ?? 0)
  if (!(refused > 0)) return null
  const what = `the server did not take ${refused} ${refused === 1 ? 'span' : 'spans'} of the run`
  return reasonOf(withoutSecret(joined(what, errorMessage), token))
}
