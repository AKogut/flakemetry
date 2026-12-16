export const WEBHOOK_TIMEOUT_MS = 8_000

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.0\.0\./,
  /^192\.168\./,
]

const isBlockedHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '')
  if (host.length === 0) return true
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true
  }
  if (host === '::1' || host === '::') return true
  // The fc/fd/fe80 prefixes name private IPv6 ranges, so they count only when the
  // host is an IPv6 address (it contains a colon) — a DNS name such as
  // fd.acme.com or fcbarcelona.com is a public host, not a private address.
  if (
    host.includes(':') &&
    (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80'))
  ) {
    return true
  }
  if (host.startsWith('::ffff:')) return isBlockedHost(host.slice('::ffff:'.length))
  return PRIVATE_V4.some((range) => range.test(host))
}

export const isSafeWebhookUrl = (raw: string): boolean => {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  return !isBlockedHost(url.hostname)
}
