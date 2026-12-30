import { BlockList, isIP } from 'node:net'

export const WEBHOOK_TIMEOUT_MS = 8_000

const REACHABLE_V6 = [
  ['2000::', 3],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
] as const

const RESERVED_V6 = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const

const RESERVED_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const

const V6_PREFIXES_WITH_V4_INSIDE = ['::ffff:', '64:ff9b::']

const PRIVATE_NAMES = ['localhost', 'local', 'internal']

const reachable = new BlockList()
for (const [network, bits] of REACHABLE_V6) reachable.addSubnet(network, bits, 'ipv6')

const reserved = new BlockList()
for (const [network, bits] of RESERVED_V6) reserved.addSubnet(network, bits, 'ipv6')
for (const [network, bits] of RESERVED_V4) {
  reserved.addSubnet(network, bits, 'ipv4')
  for (const prefix of V6_PREFIXES_WITH_V4_INSIDE) {
    reserved.addSubnet(`${prefix}${network}`, 96 + bits, 'ipv6')
  }
}

export const isPublicAddress = (address: string): boolean => {
  const version = isIP(address)
  if (version === 4) return !reserved.check(address, 'ipv4')
  return version === 6 && reachable.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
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
