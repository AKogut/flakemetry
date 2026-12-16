import { describe, expect, it, vi } from 'vitest'

import { formatDiscord } from '../discord'
import type { EmailSender } from '../email'
import type { NotificationEvent } from '../message'
import { type Channel, createDispatcher, type NotificationSender } from '../notifier'
import type { Lookup } from '../outbound'
import { formatSlack } from '../slack'

const flakyEvent: NotificationEvent = {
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

const slackChannel: Channel = {
  id: 'slack-1',
  kind: 'slack',
  webhookUrl: 'https://hooks.slack.test/abc',
  types: ['flaky_detected', 'rca_ready'],
}

describe('formatSlack', () => {
  it('builds an actionable message with a dashboard link button', () => {
    const payload = formatSlack(flakyEvent)
    expect(payload.text).toContain('New flaky test detected')
    const json = JSON.stringify(payload.blocks)
    expect(json).toContain('logs in')
    expect(json).toContain('View in Flakemetry')
    expect(json).toContain(flakyEvent.url)
  })
})

describe('formatDiscord', () => {
  it('embeds the summary, link and fields', () => {
    const payload = formatDiscord(flakyEvent)
    const embed = payload.embeds[0] as { title: string; url: string; fields: unknown[] }
    expect(embed.title).toBe('New flaky test detected')
    expect(embed.url).toBe(flakyEvent.url)
    expect(embed.fields).toHaveLength(2)
  })
})

describe('createDispatcher', () => {
  it('routes an event only to channels subscribed to its type', async () => {
    const send: NotificationSender = vi.fn(async () => ({ ok: true, status: 200 }))
    const quarantineOnly: Channel = {
      id: 'slack-2',
      kind: 'slack',
      webhookUrl: 'https://hooks.slack.test/xyz',
      types: ['quarantine_changed'],
    }
    const dispatcher = createDispatcher({ channels: [slackChannel, quarantineOnly], send })

    await dispatcher.dispatch(flakyEvent)

    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(slackChannel.webhookUrl, expect.anything())
  })

  it('does not reject when loading channels fails', async () => {
    const send: NotificationSender = vi.fn(async () => ({ ok: true, status: 200 }))
    const errors: unknown[] = []
    const dispatcher = createDispatcher({
      channels: [slackChannel],
      channelsFor: async () => {
        throw new Error('database unavailable')
      },
      send,
      onError: (error) => errors.push(error),
    })

    // Callers fire this without awaiting, so a rejection would surface as an
    // unhandled rejection and take the worker down.
    await expect(dispatcher.dispatch(flakyEvent)).resolves.toBeUndefined()
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('database unavailable')
    expect(send).not.toHaveBeenCalled()
  })

  it('also dispatches to per-event dynamic channels', async () => {
    const send: NotificationSender = vi.fn(async () => ({ ok: true, status: 200 }))
    const dynamic: Channel = {
      id: 'db:1',
      kind: 'discord',
      webhookUrl: 'https://discord.test/hook',
      types: ['flaky_detected'],
    }
    const dispatcher = createDispatcher({
      channels: [slackChannel],
      channelsFor: async () => [dynamic],
      send,
    })

    await dispatcher.dispatch(flakyEvent)

    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledWith(dynamic.webhookUrl, expect.anything())
  })

  it('suppresses duplicate events within the dedupe window and re-sends after it', async () => {
    const send: NotificationSender = vi.fn(async () => ({ ok: true, status: 200 }))
    let clock = 1_000
    const dispatcher = createDispatcher({
      channels: [slackChannel],
      send,
      now: () => clock,
      dedupeWindowMs: 10_000,
    })

    await dispatcher.dispatch(flakyEvent)
    await dispatcher.dispatch(flakyEvent)
    expect(send).toHaveBeenCalledTimes(1)

    clock += 20_000
    await dispatcher.dispatch(flakyEvent)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('lets an event hold its dedupe key for longer than the default window', async () => {
    const send: NotificationSender = vi.fn(async () => ({ ok: true, status: 200 }))
    let clock = 1_000
    const dispatcher = createDispatcher({
      channels: [slackChannel],
      send,
      now: () => clock,
      dedupeWindowMs: 10_000,
    })
    const daily = { ...flakyEvent, dedupeWindowMs: 100_000 }

    await dispatcher.dispatch(daily)
    clock += 20_000
    await dispatcher.dispatch(daily)
    expect(send).toHaveBeenCalledTimes(1)

    clock += 100_000
    await dispatcher.dispatch(daily)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('does not consume the dedupe slot when delivery fails, so it retries next time', async () => {
    let attempt = 0
    const send: NotificationSender = vi.fn(async () => {
      attempt += 1
      return attempt === 1 ? { ok: false, status: 500 } : { ok: true, status: 200 }
    })
    const errors: unknown[] = []
    const dispatcher = createDispatcher({
      channels: [slackChannel],
      send,
      onError: (error) => errors.push(error),
    })

    await dispatcher.dispatch(flakyEvent)
    await dispatcher.dispatch(flakyEvent)

    expect(send).toHaveBeenCalledTimes(2)
    expect(errors).toHaveLength(1)
  })

  it('routes an email channel to the email sender with a formatted message', async () => {
    const send: NotificationSender = vi.fn(async () => ({ ok: true, status: 200 }))
    const sendEmail: EmailSender = vi.fn(async () => ({ ok: true, status: 200 }))
    const emailChannel: Channel = {
      id: 'email-1',
      kind: 'email',
      webhookUrl: 'alerts@acme.com',
      types: ['flaky_detected'],
    }
    const dispatcher = createDispatcher({ channels: [emailChannel], send, sendEmail })

    await dispatcher.dispatch(flakyEvent)

    expect(send).not.toHaveBeenCalled()
    expect(sendEmail).toHaveBeenCalledWith(
      'alerts@acme.com',
      expect.objectContaining({ subject: expect.stringContaining('New flaky test detected') }),
    )
  })

  it('reports an error when an email channel has no configured sender', async () => {
    const errors: unknown[] = []
    const emailChannel: Channel = {
      id: 'email-1',
      kind: 'email',
      webhookUrl: 'alerts@acme.com',
      types: ['flaky_detected'],
    }
    const dispatcher = createDispatcher({
      channels: [emailChannel],
      onError: (error) => errors.push(error),
    })

    await dispatcher.dispatch(flakyEvent)

    expect(errors).toHaveLength(1)
  })
})

describe('where a Slack or Discord message may go', () => {
  const discordChannel: Channel = {
    ...slackChannel,
    id: 'discord-1',
    kind: 'discord',
    webhookUrl: 'https://discord.test/api/webhooks/1/secret-part',
  }
  const answering = (response: () => Response) => vi.fn<typeof fetch>(async () => response())
  const resolvingTo =
    (address: string): Lookup =>
    async () => [{ address, family: 4 }]
  const dispatchTo = async (
    channel: Channel,
    fetchImpl: typeof fetch,
    lookup: Lookup = resolvingTo('93.184.216.34'),
  ): Promise<string[]> => {
    const errors: string[] = []
    const dispatcher = createDispatcher({
      channels: [channel],
      fetchImpl,
      lookup,
      onError: (error) => errors.push(String(error)),
    })
    await dispatcher.dispatch(flakyEvent)
    return errors
  }

  it.each([slackChannel, discordChannel])(
    'posts the $kind message when the host resolves to a public address',
    async (channel) => {
      const fetchImpl = answering(() => new Response(null, { status: 204 }))

      expect(await dispatchTo(channel, fetchImpl)).toEqual([])

      const [url, init] = fetchImpl.mock.calls[0]!
      expect(url).toBe(channel.webhookUrl)
      expect(init?.redirect).toBe('manual')
      expect(new Headers(init?.headers).get('content-type')).toBe('application/json')
      expect(String(init?.body)).toContain('New flaky test detected')
    },
  )

  it.each([slackChannel, discordChannel])(
    'does not send to a $kind address whose host resolves to a private one',
    async (channel) => {
      const fetchImpl = answering(() => new Response(null, { status: 200 }))

      const errors = await dispatchTo(channel, fetchImpl, resolvingTo('169.254.169.254'))

      expect(fetchImpl).not.toHaveBeenCalled()
      expect(errors).toHaveLength(1)
      expect(errors[0]).toContain('private address')
      expect(errors[0]).not.toContain(channel.webhookUrl)
    },
  )

  it.each([slackChannel, discordChannel])(
    'does not follow a redirect from a $kind address',
    async (channel) => {
      const fetchImpl = answering(
        () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }),
      )

      const errors = await dispatchTo(channel, fetchImpl)

      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(errors[0]).toContain('returned 302')
    },
  )

  it('leaves what the receiver answered out of the log', async () => {
    const fetchImpl = answering(() => new Response('internal page', { status: 500 }))

    const errors = await dispatchTo(slackChannel, fetchImpl)

    expect(errors[0]).toContain('returned 500')
    expect(errors[0]).not.toContain('internal page')
  })
})

describe('what Discord accepts', () => {
  const embedOf = (event: NotificationEvent) =>
    formatDiscord(event).embeds[0] as {
      title: string
      description: string
      fields?: { name: string; value: string }[]
    }

  it('leaves out a field with no value, which Discord answers with a 400', () => {
    const embed = embedOf({
      ...flakyEvent,
      fields: [
        { label: 'Suite', value: '' },
        { label: 'Note', value: '   ' },
        { label: 'File', value: 'e2e/login.spec.ts' },
      ],
    })
    expect(embed.fields?.map((field) => field.name)).toEqual(['File'])
  })

  it('sends no fields at all when none has a value', () => {
    const embed = embedOf({ ...flakyEvent, fields: [{ label: 'Suite', value: '' }] })
    expect(embed.fields).toBeUndefined()
  })

  it('stays inside every limit Discord enforces, however long the text', () => {
    const long = 'x'.repeat(10_000)
    const payload = formatDiscord({
      ...flakyEvent,
      heading: long,
      summary: long,
      fields: Array.from({ length: 40 }, () => ({ label: long, value: long })),
    })
    const embed = payload.embeds[0] as {
      title: string
      description: string
      fields: { name: string; value: string }[]
    }

    expect(payload.content.length).toBeLessThanOrEqual(2000)
    expect(embed.title.length).toBeLessThanOrEqual(256)
    expect(embed.description.length).toBeLessThanOrEqual(4096)
    expect(embed.fields.length).toBeLessThanOrEqual(25)
    for (const field of embed.fields) {
      expect(field.name.length).toBeLessThanOrEqual(256)
      expect(field.value.length).toBeLessThanOrEqual(1024)
    }
    const total =
      embed.title.length +
      embed.description.length +
      embed.fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0)
    expect(total).toBeLessThanOrEqual(6000)
  })

  it('cannot ping a server, whatever a test title says', () => {
    expect(formatDiscord(flakyEvent).allowed_mentions).toEqual({ parse: [] })
  })
})
