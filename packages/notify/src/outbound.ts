import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import { type Address, type Post, postTo } from './connection'
import { dropBody, errorExcerpt } from './excerpt'
import {
  CONNECTION_REASON,
  PRIVATE_HOST_REASON,
  PRIVATE_URL_REASON,
  statusReason,
  timeoutReason,
} from './reason'
import { addressInHost, isPublicAddress, isSafeWebhookUrl, WEBHOOK_TIMEOUT_MS } from './webhook'

export const SIGNATURE_HEADER = 'x-flakemetry-signature'
export const EVENT_HEADER = 'x-flakemetry-event'
export const DELIVERY_HEADER = 'x-flakemetry-delivery'

/** Receivers should reject anything older than this, and the docs say so. */
export const SIGNATURE_TOLERANCE_SECONDS = 300

export const generateWebhookSecret = (): string => `whsec_${randomBytes(32).toString('hex')}`

/**
 * Signed over `timestamp.body` rather than the body alone, so a captured request cannot be
 * replayed later: the timestamp is inside what the signature covers, and a receiver that
 * checks its age gets replay protection for free.
 */
export const signWebhook = (secret: string, timestamp: number, body: string): string =>
  createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')

export const signatureHeader = (secret: string, timestamp: number, body: string): string =>
  `t=${timestamp},v1=${signWebhook(secret, timestamp, body)}`

/**
 * Provided so receivers written against this codebase have a correct comparison to copy.
 * A plain `===` on a signature leaks it a byte at a time to anyone who can measure.
 */
export const verifyWebhook = (
  secret: string,
  timestamp: number,
  body: string,
  candidate: string,
): boolean => {
  const expected = Buffer.from(signWebhook(secret, timestamp, body), 'utf8')
  const given = Buffer.from(candidate, 'utf8')
  if (expected.length !== given.length) return false
  return timingSafeEqual(expected, given)
}

export type Lookup = (hostname: string) => Promise<Address[]>

const defaultLookup: Lookup = async (hostname) => dnsLookup(hostname, { all: true })

const headerSafe = (text: string): string => text.replace(/[^\x20-\x7e]/gu, encodeURIComponent)

/**
 * The name check alone is not enough. `isSafeWebhookUrl` rejects hostnames that *look*
 * internal, but a public name resolving to 169.254.169.254 passes it and reaches the cloud
 * metadata service — the standard way a webhook feature becomes an SSRF.
 *
 * Every resolved address has to be public. Not the first one: a name that returns one public
 * and one private address would otherwise be a coin toss.
 *
 * The addresses are returned rather than a yes, because the request has to go to these and not
 * to whatever the name resolves to a moment later. An empty list means that the host is refused.
 */
export const publicAddressesOf = async (
  hostname: string,
  lookup: Lookup = defaultLookup,
): Promise<Address[]> => {
  const written = addressInHost(hostname)
  if (written) return isPublicAddress(written) ? [{ address: written, family: isIP(written) }] : []
  try {
    const addresses = await lookup(hostname)
    return addresses.every(({ address }) => isPublicAddress(address)) ? addresses : []
  } catch {
    return []
  }
}

export interface WebhookDelivery {
  ok: boolean
  status?: number
  error?: string
  reason?: string
}

export interface PostToPublicUrlOptions {
  url: string
  body: string
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
  lookup?: Lookup
  timeoutMs?: number
}

const abortOf = (signal: AbortSignal): Promise<never> =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })

const describe = (error: unknown): string => {
  const { message, code } = Object(error) as { message?: unknown; code?: unknown }
  return String(message || code || error)
}

export const postToPublicUrl = async (
  options: PostToPublicUrlOptions,
): Promise<WebhookDelivery> => {
  if (!isSafeWebhookUrl(options.url)) {
    return {
      ok: false,
      error: 'url must be https and must not name a private or reserved address',
      reason: PRIVATE_URL_REASON,
    }
  }

  const controller = new AbortController()
  const timeoutMs = options.timeoutMs ?? WEBHOOK_TIMEOUT_MS
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const addresses = await Promise.race([
      publicAddressesOf(new URL(options.url).hostname, options.lookup),
      abortOf(controller.signal),
    ])
    if (addresses.length === 0) {
      return {
        ok: false,
        error: 'hostname does not resolve or resolves to a private or reserved address',
        reason: PRIVATE_HOST_REASON,
      }
    }

    const post: Post = options.fetchImpl ?? postTo(addresses)
    const response = await post(options.url, {
      method: 'POST',
      // A 302 to the metadata service would defeat every check above, and following one is
      // never something a webhook receiver legitimately needs.
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'flakemetry-webhook/1',
        ...options.headers,
      },
      body: options.body,
    })

    const { status } = response
    if (status >= 300 && status < 400) {
      dropBody(response)
      return {
        ok: false,
        status,
        error: 'redirects are not followed',
        reason: statusReason(status),
      }
    }
    if (!response.ok) {
      // Read a little of the body for the operator, never enough to be a place to stash data,
      // and never parsed.
      return {
        ok: false,
        status,
        error: await errorExcerpt(response),
        reason: statusReason(status),
      }
    }
    dropBody(response)
    return { ok: true, status }
  } catch (error) {
    return controller.signal.aborted
      ? { ok: false, error: 'timed out', reason: timeoutReason(timeoutMs) }
      : { ok: false, error: describe(error), reason: CONNECTION_REASON }
  } finally {
    clearTimeout(timer)
  }
}

export interface DeliverWebhookOptions {
  url: string
  secret: string
  event: string
  payload: unknown
  deliveryId: string
  now?: () => number
  fetchImpl?: typeof fetch
  lookup?: Lookup
  timeoutMs?: number
}

export const deliverWebhook = async (options: DeliverWebhookOptions): Promise<WebhookDelivery> => {
  const body = JSON.stringify(options.payload)
  const timestamp = Math.floor((options.now?.() ?? Date.now()) / 1000)
  return postToPublicUrl({
    url: options.url,
    body,
    headers: {
      [EVENT_HEADER]: options.event,
      [DELIVERY_HEADER]: headerSafe(options.deliveryId),
      [SIGNATURE_HEADER]: signatureHeader(options.secret, timestamp, body),
    },
    fetchImpl: options.fetchImpl,
    lookup: options.lookup,
    timeoutMs: options.timeoutMs,
  })
}
