import { isIP } from 'node:net'

export type TrustProxy = boolean | string[]

const NAMED_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal'])

const isTrustedRange = (entry: string): boolean => {
  if (NAMED_RANGES.has(entry)) return true
  const parts = entry.split('/')
  if (parts.length > 2) return false
  const [address = '', prefix] = parts
  const family = isIP(address)
  if (family === 0) return false
  if (prefix === undefined) return true
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128)
}

export const parseTrustProxy = (value: string | undefined): TrustProxy => {
  const raw = value?.trim() ?? ''
  if (raw === '' || raw.toLowerCase() === 'false') return false
  if (raw.toLowerCase() === 'true') return true

  if (/^\d+$/.test(raw)) {
    throw new Error(
      `FLAKEMETRY_TRUST_PROXY is "${raw}", a hop count. Fastify no longer trusts a proxy by hop count, because a client that reaches the api directly could then pick its own address. Name the proxy instead: its address or CIDR, or uniquelocal for a proxy on a private network.`,
    )
  }

  const entries = raw.split(',').map((entry) => entry.trim())
  const invalid = entries.filter((entry) => !isTrustedRange(entry))
  if (invalid.length > 0) {
    throw new Error(
      `FLAKEMETRY_TRUST_PROXY has ${invalid.map((entry) => `"${entry}"`).join(', ')}, which is not an address, a CIDR or one of loopback, linklocal and uniquelocal. Set it to true, false, or a comma-separated list of those.`,
    )
  }
  return entries
}
