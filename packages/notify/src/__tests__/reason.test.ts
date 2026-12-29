import { createServer } from 'node:net'

import { createTransport } from 'nodemailer'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createSmtpSender, type SmtpConfig, smtpOptions } from '../email'
import { CHANNEL_TEST, type NotificationEvent } from '../message'
import { type Channel, createDispatcher, type DispatcherOptions } from '../notifier'
import type { Lookup } from '../outbound'
import { timeoutReason } from '../reason'

const PATH = 'T000-B000-path-that-is-a-key'
const ADDRESS = `https://hooks.example.test/services/${PATH}?sig=${PATH}`
const SECRET = 'whsec_only-the-receiver-knows'
const MAILBOX = 'alerts.team@acme.example.com'
const PASSWORD = 'smtp-password-of-the-worker'

const event: NotificationEvent = {
  type: CHANNEL_TEST,
  projectId: 'p1',
  heading: 'Test message',
  summary: 'This is only a test.',
  dedupeKey: 'channel_test:1',
}

const channelOf = (kind: Channel['kind'], webhookUrl = ADDRESS): Channel => ({
  id: `db:${kind}`,
  kind,
  webhookUrl: kind === 'email' ? MAILBOX : webhookUrl,
  types: [],
  ...(kind === 'webhook' ? { secret: SECRET } : {}),
})

const inPublic: Lookup = async () => [{ address: '93.184.216.34', family: 4 }]

const reasonOf = async (
  channel: Channel,
  options: Partial<DispatcherOptions> = {},
): Promise<string> => {
  const { failure } = await createDispatcher({ channels: [], lookup: inPublic, ...options }).sendTo(
    channel,
    event,
  )
  if (failure === null) throw new Error('the message arrived')
  expect(failure).toMatch(/^[^\r\n]{1,100}$/)
  for (const secret of [PATH, SECRET, MAILBOX, 'alerts.team', PASSWORD, 'hooks.example.test']) {
    expect(failure).not.toContain(secret)
  }
  return failure
}

const answering = (status: number, headers = {}) =>
  vi.fn<typeof fetch>(
    async (url) =>
      new Response(`no such hook: ${String(url)} ${SECRET}\n<html>`, { status, headers }),
  )

const failingWith = (error: unknown) =>
  vi.fn<typeof fetch>(async () => {
    throw error
  })

describe.each(['slack', 'discord', 'teams', 'webhook'] as const)('why %s got nothing', (kind) => {
  const channel = channelOf(kind)

  it('names the status, and nothing of what the server wrote', async () => {
    expect(await reasonOf(channel, { fetchImpl: answering(404) })).toBe('the server answered 404')
    expect(await reasonOf(channel, { fetchImpl: answering(500) })).toBe('the server answered 500')
  })

  it('names a redirect, and not where it leads', async () => {
    const fetchImpl = answering(302, { location: ADDRESS })

    expect(await reasonOf(channel, { fetchImpl })).toBe(
      'the server answered 302, and redirects are not followed',
    )
  })

  it('names the code of a failed connection, and not its message', async () => {
    const refused = new TypeError(`fetch failed for ${ADDRESS}`, {
      cause: Object.assign(new Error(`connect ECONNREFUSED ${ADDRESS}`), { code: 'ECONNREFUSED' }),
    })

    expect(await reasonOf(channel, { fetchImpl: failingWith(refused) })).toBe(
      'the connection failed (ECONNREFUSED)',
    )
  })

  it.each([
    ['a message', new Error(`cannot reach ${ADDRESS}`)],
    ['a code that is a sentence', Object.assign(new Error('x'), { code: `no ${ADDRESS}` })],
    ['no error at all', undefined],
  ])('leaves out %s', async (_name, error) => {
    expect(await reasonOf(channel, { fetchImpl: failingWith(error) })).toBe('the connection failed')
  })

  it('says that the address holds a password, without the password', async () => {
    const withPassword = channelOf(kind, `https://user:${PASSWORD}@hooks.example.test/${PATH}`)

    const reason = await reasonOf(withPassword)

    expect(reason).toContain('or hold a password')
    expect(reason).not.toContain(PASSWORD)
  })

  it('says that the host is private or unknown, and that the address is not https', async () => {
    const lookup: Lookup = async () => [{ address: '10.0.0.4', family: 4 }]

    expect(await reasonOf(channel, { lookup })).toContain('private or reserved address')
    expect(await reasonOf(channelOf(kind, `http://hooks.example.test/${PATH}`))).toContain('https')
  })
})

describe('why a signed webhook got nothing', () => {
  it('says that the channel has no secret', async () => {
    const unsigned: Channel = { ...channelOf('slack'), kind: 'webhook' }

    expect(await reasonOf(unsigned)).toBe('the channel has no signing secret')
  })
})

describe('why nobody answered', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('says how long the worker waited', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error(`aborted ${ADDRESS}`)))
        }),
    )

    const reason = reasonOf(channelOf('slack'), { fetchImpl })
    await vi.advanceTimersByTimeAsync(8_000)

    expect(await reason).toBe('no answer within 8 seconds')
    expect(timeoutReason(20_000)).toBe('no answer within 20 seconds')
  })
})

describe('why an email got nothing', () => {
  const mailbox = channelOf('email')
  const closing: (() => void)[] = []

  afterEach(() => {
    for (const close of closing.splice(0)) close()
  })

  const serverThat = async (answers: Record<string, string>): Promise<SmtpConfig> => {
    const server = createServer((socket) => {
      socket.write('220 mail.test ready\r\n')
      socket.on('error', () => undefined)
      socket.on('data', (data) => {
        const command = String(data).slice(0, 4).toUpperCase()
        const answer = answers[command]
        if (command === 'EHLO') socket.write('250-mail.test\r\n250 AUTH PLAIN\r\n')
        else socket.write(answer ? `${answer}\r\n` : '250 ok\r\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closing.push(() => server.close())
    return {
      host: '127.0.0.1',
      port: (server.address() as { port: number }).port,
      secure: false,
      user: 'worker',
      pass: PASSWORD,
      from: 'flakemetry@acme.example.com',
    }
  }

  const refusedBy = async (config: SmtpConfig) =>
    reasonOf(mailbox, { sendEmail: createSmtpSender(config) })

  it('says that the worker has no SMTP settings', async () => {
    expect(await reasonOf(mailbox)).toBe('no SMTP settings on the worker')
  })

  it('names the answer to a refused login, and not the password', async () => {
    const config = await serverThat({ AUTH: `535 5.7.8 ${PASSWORD} is wrong for ${MAILBOX}` })

    expect(await refusedBy(config)).toBe('the mail server refused the login with 535')
  })

  it('names the answer to a refused recipient, and not the address', async () => {
    const config = await serverThat({
      AUTH: '235 ok',
      RCPT: `550 5.1.1 <${MAILBOX}>: user unknown`,
    })

    expect(await refusedBy(config)).toBe('the mail server answered 550')
  })

  it('names the code when there is no mail server at all', async () => {
    const config = await serverThat({})
    for (const close of closing.splice(0)) close()

    expect(await refusedBy(config)).toBe('the connection to the mail server failed (ESOCKET)')
  })

  it('names the code when the message is refused before it is sent', async () => {
    const config = await serverThat({ AUTH: '235 ok' })
    const nobody = { ...mailbox, webhookUrl: `not an address ${PASSWORD}` }

    expect(await reasonOf(nobody, { sendEmail: createSmtpSender(config) })).toBe(
      'the mail server did not take the message (EENVELOPE)',
    )
  })

  it.each([
    ['takes the connection and says nothing', ''],
    ['greets and then says nothing', '220 mail.test ready\r\n'],
  ])('does not wait forever for a mail server that %s', async (_name, greeting) => {
    const server = createServer((socket) => {
      socket.on('error', () => undefined)
      socket.on('data', () => undefined)
      if (greeting) socket.write(greeting)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closing.push(() => server.close())
    const { port } = server.address() as { port: number }
    const config = { host: '127.0.0.1', port, secure: false, from: 'x@acme.example.com' }
    const limits = { connectionTimeout: 200, greetingTimeout: 200, socketTimeout: 200 }

    const sendEmail = createSmtpSender(config, createTransport(smtpOptions(config, limits)))

    expect(await reasonOf(mailbox, { sendEmail })).toBe('no answer from the mail server')
  })

  it('gives a mail server a minute at most between two answers', () => {
    const config = { host: 'mail.test', port: 587, secure: false, from: 'x@acme.example.com' }

    const { connectionTimeout, greetingTimeout, socketTimeout } = smtpOptions(config)

    expect(Math.max(connectionTimeout, greetingTimeout, socketTimeout)).toBeLessThanOrEqual(60_000)
  })

  it('says that the mail server is silent', async () => {
    const silent = Object.assign(new Error(`Timeout for ${MAILBOX}`), { code: 'ETIMEDOUT' })
    const transport = { sendMail: async () => Promise.reject(silent) }
    const sendEmail = createSmtpSender(
      { host: 'mail.test', port: 587, secure: false, from: 'x@acme.example.com' },
      transport as never,
    )

    expect(await reasonOf(mailbox, { sendEmail })).toBe('no answer from the mail server')
  })
})
