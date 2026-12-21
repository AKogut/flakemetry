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
    'https://[fc::1]/hook',
    'https://[::ffff:8.8.8.8]/hook',
    'https://8.8.8.8/hook',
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

  it('rejects malformed input', () => {
    expect(isSafeWebhookUrl('not-a-url')).toBe(false)
    expect(isSafeWebhookUrl('')).toBe(false)
  })
})
