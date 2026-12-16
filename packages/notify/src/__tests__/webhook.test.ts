import { describe, expect, it } from 'vitest'

import { isSafeWebhookUrl } from '../webhook'

describe('isSafeWebhookUrl', () => {
  it('accepts public https webhooks', () => {
    expect(isSafeWebhookUrl('https://hooks.slack.com/services/T/B/x')).toBe(true)
    expect(isSafeWebhookUrl('https://discord.com/api/webhooks/1/abc')).toBe(true)
  })

  it('accepts DNS names that start with an IPv6 private-range prefix', () => {
    expect(isSafeWebhookUrl('https://fd.acme.com/hook')).toBe(true)
    expect(isSafeWebhookUrl('https://fcbarcelona.com/hook')).toBe(true)
    expect(isSafeWebhookUrl('https://fe80.example.com/hook')).toBe(true)
  })

  it('rejects plaintext http', () => {
    expect(isSafeWebhookUrl('http://hooks.slack.com/services/T/B/x')).toBe(false)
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
      'https://[fd00::1]/hook',
      'https://[fc00::1]/hook',
      'https://[fe80::1]/hook',
      'https://svc.internal/hook',
    ]) {
      expect(isSafeWebhookUrl(url)).toBe(false)
    }
  })

  it('rejects malformed input', () => {
    expect(isSafeWebhookUrl('not-a-url')).toBe(false)
    expect(isSafeWebhookUrl('')).toBe(false)
  })
})
