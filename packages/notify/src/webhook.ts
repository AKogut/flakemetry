import { BlockList, isIP } from 'node:net'

export const WEBHOOK_TIMEOUT_MS = 8_000

const PRIVATE_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
] as const

const PRIVATE_V6 = [
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
] as const

const V6_PREFIXES_WITH_V4_INSIDE = ['::', '::ffff:', '64:ff9b::']

const PRIVATE_NAMES = ['localhost', 'local', 'internal']

const privateAddresses = new BlockList()
for (const [network, bits] of PRIVATE_V4) {
  privateAddresses.addSubnet(network, bits, 'ipv4')
  for (const prefix of V6_PREFIXES_WITH_V4_INSIDE) {
    privateAddresses.addSubnet(`${prefix}${network}`, 96 + bits, 'ipv6')
  }
}
for (const [network, bits] of PRIVATE_V6) privateAddresses.addSubnet(network, bits, 'ipv6')

export const isPublicAddress = (address: string): boolean => {
  const version = isIP(address)
  return version !== 0 && !privateAddresses.check(address, version === 6 ? 'ipv6' : 'ipv4')
}

export const addressInHost = (hostname: string): string | null => {
  const host = hostname.replace(/^\[(.*)\]$/, '$1')
  return isIP(host) === 0 ? null : host
}

const isPublicHost = (hostname: string): boolean => {
  const address = addressInHost(hostname)
  if (address) return isPublicAddress(address)
  const name = hostname.toLowerCase().replace(/\.+$/, '')
  return (
    name.length > 0 &&
    !PRIVATE_NAMES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`))
  )
}

export const isSafeWebhookUrl = (raw: string): boolean => {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.username || url.password) return false
  return url.protocol === 'https:' && isPublicHost(url.hostname)
}
