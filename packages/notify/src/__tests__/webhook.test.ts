import { describe, expect, it } from 'vitest'

import { isSafeWebhookUrl } from '../webhook'

describe('isSafeWebhookUrl', () => {
  it('accepts public https webhooks', () => {
    expect(isSafeWebhookUrl('https://hooks.slack.com/services/T/B/x')).toBe(true)
    expect(isSafeWebhookUrl('https://discord.com/api/webhooks/1/abc')).toBe(true)
  })

  it('rejects plaintext http', () => {
    expect(isSafeWebhookUrl('http://hooks.slack.com/services/T/B/x')).toBe(false)
  })

  it('rejects a name or a password in the address, which no request can be sent to', () => {
    expect(isSafeWebhookUrl('https://bot:hunter2@hooks.example.com/x')).toBe(false)
    expect(isSafeWebhookUrl('https://bot@hooks.example.com/x')).toBe(false)
    expect(isSafeWebhookUrl('https://hooks.example.com/x?to=bot@example.com')).toBe(true)
  })

  it('rejects loopback, private and link-local hosts', () => {
    for (const url of [
      'https://localhost/hook',
      'https://127.0.0.1/hook',
      'https://10.0.0.5/hook',
      'https://192.168.1.10/hook',
      'https://172.16.9.9/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/hook',
      'https://svc.internal/hook',
    ]) {
      expect(isSafeWebhookUrl(url)).toBe(false)
    }
  })

  it.each([
    'https://fd.acme.com/hook',
    'https://fcbarcelona.com/hook',
    'https://fe80.example.com/hook',
    'https://10.example.com/hook',
    'https://[2606:4700:4700::1111]/hook',
    'https://[2001:4860:4860::8888]/hook',
    'https://[2a00:1450:4001::1]/hook',
    'https://[::ffff:8.8.8.8]/hook',
    'https://[64:ff9b::8.8.8.8]/hook',
    'https://8.8.8.8/hook',
    'https://192.0.1.1/hook',
    'https://192.88.98.1/hook',
    'https://198.17.255.255/hook',
    'https://198.20.0.1/hook',
    'https://223.255.255.255/hook',
  ])('accepts %s', (url) => {
    expect(isSafeWebhookUrl(url)).toBe(true)
  })

  it.each([
    'https://[fd00::1]/hook',
    'https://[fc00::1]/hook',
    'https://[FD12:3456:789A::1]/hook',
    'https://[fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/hook',
    'https://[fe80::1]/hook',
    'https://[feb0::1]/hook',
    'https://[fec0::1]/hook',
    'https://[::]/hook',
    'https://[0:0:0:0:0:0:0:1]/hook',
    'https://[::ffff:10.0.0.1]/hook',
    'https://[::ffff:a00:1]/hook',
    'https://[0:0:0:0:0:FFFF:A9FE:A9FE]/hook',
    'https://[::10.0.0.1]/hook',
    'https://[64:ff9b::169.254.169.254]/hook',
    'https://10.0.0.1./hook',
    'https://167772161/hook',
    'https://0x7f000001/hook',
    'https://0x7f.1/hook',
    'https://012.0.0.1/hook',
    'https://127.1/hook',
    'https://0.0.0.0/hook',
    'https://100.64.0.1/hook',
    'https://192.0.0.8/hook',
    'https://LOCALHOST/hook',
    'https://localhost./hook',
    'https://svc.internal./hook',
    'https://printer.local./hook',
  ])('rejects %s', (url) => {
    expect(isSafeWebhookUrl(url)).toBe(false)
  })

  it.each([
    ['documentation', '192.0.2.1'],
    ['documentation', '198.51.100.7'],
    ['documentation', '203.0.113.255'],
    ['documentation', '[2001:db8::1]'],
    ['documentation', '[3fff:fff::1]'],
    ['benchmarks', '198.18.0.1'],
    ['benchmarks', '198.19.255.255'],
    ['benchmarks', '[2001:2::1]'],
    ['multicast', '224.0.0.1'],
    ['multicast', '239.255.255.250'],
    ['multicast', '[ff02::1]'],
    ['future use', '240.0.0.1'],
    ['broadcast', '255.255.255.255'],
    ['a 6to4 relay', '192.88.99.1'],
    ['6to4', '[2002:808:808::1]'],
    ['Teredo', '[2001:0:808:808::1]'],
    ['a local translator', '[64:ff9b:1::808:808]'],
    ['an IPv4-compatible address', '[::8.8.8.8]'],
    ['discarded traffic', '[100::1]'],
    ['segment routing', '[5f00::1]'],
    ['no use yet', '[fc::1]'],
    ['no use yet', '[4000::1]'],
    ['a mapped reserved address', '[::ffff:198.18.0.1]'],
    ['a translated reserved address', '[64:ff9b::224.0.0.1]'],
  ])('rejects an address set aside for %s, %s', (_use, host) => {
    expect(isSafeWebhookUrl(`https://${host}/hook`)).toBe(false)
  })

  it('rejects malformed input', () => {
    expect(isSafeWebhookUrl('not-a-url')).toBe(false)
    expect(isSafeWebhookUrl('')).toBe(false)
  })
})
