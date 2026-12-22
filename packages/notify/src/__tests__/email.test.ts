import { createTransport } from 'nodemailer'
import { describe, expect, it } from 'vitest'

import {
  createSmtpSender,
  formatEmail,
  isEmailAddress,
  parseSmtpConfig,
  reachesEveryRecipient,
} from '../email'
import type { NotificationEvent } from '../message'

const event: NotificationEvent = {
  type: 'flaky_detected',
  projectId: 'p1',
  heading: 'New flaky test detected',
  summary: '`auth › logs in` is now flaky (score 0.82)',
  url: 'https://flakemetry.example.com/p1/tests/t1',
  fields: [
    { label: 'Suite', value: 'auth' },
    { label: 'Score', value: '0.82' },
  ],
  dedupeKey: 'flaky_detected:t1',
}

describe('formatEmail', () => {
  it('builds a subject and a plain-text body with fields and link', () => {
    const message = formatEmail(event)
    expect(message.subject).toBe('[Flakemetry] New flaky test detected')
    expect(message.text).toContain('is now flaky')
    expect(message.text).toContain('Suite: auth')
    expect(message.text).toContain('Score: 0.82')
    expect(message.text).toContain(event.url)
  })
})

describe('isEmailAddress', () => {
  it('accepts a plausible address and rejects junk', () => {
    expect(isEmailAddress('alerts@acme.com')).toBe(true)
    expect(isEmailAddress('not-an-email')).toBe(false)
    expect(isEmailAddress('https://hooks.slack.com/x')).toBe(false)
    expect(isEmailAddress('')).toBe(false)
  })

  it('needs a dot inside the domain, not at either end of it', () => {
    expect(isEmailAddress('a@b.c')).toBe(true)
    expect(isEmailAddress('a@.b.c')).toBe(true)
    expect(isEmailAddress('a@b..c')).toBe(true)
    expect(isEmailAddress('a@.bc')).toBe(false)
    expect(isEmailAddress('a@bc.')).toBe(false)
    expect(isEmailAddress('a@b.c@d.e')).toBe(false)
    expect(isEmailAddress('a b@c.d')).toBe(false)
  })

  it('answers in linear time on input built to backtrack', () => {
    const started = performance.now()
    expect(isEmailAddress(`!@!.${'!.'.repeat(100_000)} `)).toBe(false)
    expect(performance.now() - started).toBeLessThan(1_000)
  }, 5_000)
})

describe('reachesEveryRecipient', () => {
  const envelopeOf = async (to: string): Promise<string[]> => {
    const transport = createTransport({ streamTransport: true })
    const { envelope } = await transport.sendMail({ from: 'flakemetry@test', to, text: 'body' })
    return envelope.to
  }

  it.each([
    ['qa@acme.com', ['qa@acme.com']],
    ['ops@localhost', ['ops@localhost']],
    ['a@acme.com, b@acme.com', ['a@acme.com', 'b@acme.com']],
    ['a@acme.com;b@acme.com', ['a@acme.com', 'b@acme.com']],
    ['a@acme.com,', ['a@acme.com']],
    ['QA <qa@acme.com>', ['qa@acme.com']],
    ['"QA, web" <qa@acme.com>, b@acme.com', ['qa@acme.com', 'b@acme.com']],
    ['"old@acme.com" <new@acme.com>', ['new@acme.com']],
  ])('takes %s, which the mail client sends to everyone in it', async (target, everyone) => {
    expect(reachesEveryRecipient(target)).toBe(true)
    expect(await envelopeOf(target)).toEqual(everyone)
  })

  it.each([
    '',
    ' ',
    'qa',
    'not an address',
    'https://hooks.slack.com/services/T/B/x',
    'a@acme.com b@acme.com',
    'a@acme.com, broken',
    'a@b@acme.com',
    '@acme.com',
    'qa@',
    'team:;',
  ])('refuses "%s"', (target) => {
    expect(reachesEveryRecipient(target)).toBe(false)
  })

  it.each(['a@b ', 'a@b,', 'a:', '<', '"', '('])(
    'reads many repeats of %s fast',
    (part) => {
      const started = performance.now()
      reachesEveryRecipient(part.repeat(30_000))
      expect(performance.now() - started).toBeLessThan(2_000)
    },
    5_000,
  )
})

describe('parseSmtpConfig', () => {
  it('returns null without a host or from address', () => {
    expect(parseSmtpConfig({})).toBeNull()
    expect(parseSmtpConfig({ FLAKEMETRY_SMTP_HOST: 'smtp.test' })).toBeNull()
  })

  it('parses config and infers TLS on port 465', () => {
    const config = parseSmtpConfig({
      FLAKEMETRY_SMTP_HOST: 'smtp.test',
      FLAKEMETRY_SMTP_FROM: 'bot@acme.com',
      FLAKEMETRY_SMTP_PORT: '465',
      FLAKEMETRY_SMTP_USER: 'u',
      FLAKEMETRY_SMTP_PASS: 'p',
    })
    expect(config).toEqual({
      host: 'smtp.test',
      port: 465,
      secure: true,
      user: 'u',
      pass: 'p',
      from: 'bot@acme.com',
    })
  })

  it('defaults to port 587 without TLS', () => {
    const config = parseSmtpConfig({
      FLAKEMETRY_SMTP_HOST: 'smtp.test',
      FLAKEMETRY_SMTP_FROM: 'bot@acme.com',
    })
    expect(config?.port).toBe(587)
    expect(config?.secure).toBe(false)
  })
})

describe('createSmtpSender', () => {
  it('sends through the transport and reports success', async () => {
    // jsonTransport keeps this off the network while still exercising nodemailer's
    // real sendMail path, so a breaking change in the client surfaces here.
    const transport = createTransport({ jsonTransport: true })
    const sender = createSmtpSender(
      { host: 'smtp.test', port: 587, secure: false, from: 'flakemetry@test' },
      transport,
    )

    const result = await sender('owner@test', { subject: 'Flaky test', text: 'body' })

    expect(result).toEqual({ ok: true, status: 200 })
  })
})
