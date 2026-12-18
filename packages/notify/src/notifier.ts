import { formatDiscord } from './discord'
import { type EmailSender, formatEmail } from './email'
import type { NotificationEvent, NotificationType } from './message'
import { deliverWebhook, type Lookup, postToPublicUrl, type WebhookDelivery } from './outbound'
import { formatSlack } from './slack'
import { formatTeams } from './teams'

export type ChannelKind = 'slack' | 'discord' | 'teams' | 'email' | 'webhook'

export interface Channel {
  id: string
  kind: ChannelKind
  webhookUrl: string
  types: readonly NotificationType[]
  /** Only a `webhook` channel has one; it is what the receiver verifies the HMAC with. */
  secret?: string
}

export interface SendResult {
  ok: boolean
  status: number
  error?: string
}

export type NotificationSender = (url: string, payload: unknown) => Promise<SendResult>

export interface DispatcherOptions {
  channels: readonly Channel[]
  channelsFor?: (event: NotificationEvent) => Promise<readonly Channel[]>
  projectNameOf?: (projectId: string) => Promise<string | null>
  send?: NotificationSender
  sendEmail?: EmailSender
  now?: () => number
  dedupeWindowMs?: number
  onError?: (error: unknown) => void
  fetchImpl?: typeof fetch
  lookup?: Lookup
}

export interface Dispatcher {
  dispatch: (event: NotificationEvent) => Promise<void>
}

const toSendResult = ({ ok, status, error }: WebhookDelivery): SendResult => ({
  ok,
  status: status ?? 0,
  ...(status === undefined && error ? { error } : {}),
})

const failureOf = (channel: Channel, result: SendResult): string =>
  result.error
    ? `notify: ${channel.kind} channel ${channel.id} got nothing: ${result.error}`
    : `notify: ${channel.kind} channel ${channel.id} returned ${result.status}`

const format = (channel: Channel, event: NotificationEvent): unknown => {
  if (channel.kind === 'slack') return formatSlack(event)
  if (channel.kind === 'teams') return formatTeams(event)
  return formatDiscord(event)
}

const defaultEmailSender: EmailSender = async () => {
  throw new Error('notify: email channel requires SMTP configuration')
}

export const createDispatcher = (options: DispatcherOptions): Dispatcher => {
  const { fetchImpl, lookup } = options
  const send: NotificationSender =
    options.send ??
    (async (url, payload) =>
      toSendResult(
        await postToPublicUrl({ url, body: JSON.stringify(payload), fetchImpl, lookup }),
      ))
  const sendEmail = options.sendEmail ?? defaultEmailSender
  const now = options.now ?? (() => Date.now())
  const window = options.dedupeWindowMs ?? 6 * 60 * 60 * 1000
  const onError = options.onError ?? (() => undefined)
  const suppressedUntil = new Map<string, number>()

  const prune = (at: number): void => {
    for (const [key, until] of suppressedUntil) {
      if (until <= at) suppressedUntil.delete(key)
    }
  }

  return {
    async dispatch(event) {
      // Callers fire this without awaiting, so a rejection here would surface as an
      // unhandled rejection and take the process down. Loading channels can fail —
      // it reads the database — so nothing in here is allowed to escape.
      try {
        await dispatchOrThrow(event)
      } catch (error) {
        onError(error)
      }
    },
  }

  /**
   * A webhook channel also goes out signed, with an HMAC the receiver can check. Every URL
   * here is typed by a user or synced by a CI job, so Slack, Discord and Teams take the same
   * path of DNS verification and no redirects.
   */
  async function deliver(channel: Channel, event: NotificationEvent): Promise<SendResult> {
    if (channel.kind === 'email') return sendEmail(channel.webhookUrl, formatEmail(event))
    if (channel.kind !== 'webhook') return send(channel.webhookUrl, format(channel, event))

    if (!channel.secret) {
      throw new Error(`notify: webhook channel ${channel.id} has no signing secret`)
    }
    return toSendResult(
      await deliverWebhook({
        url: channel.webhookUrl,
        secret: channel.secret,
        event: event.type,
        payload: { event: event.type, ...event },
        deliveryId: `${channel.id}:${event.dedupeKey}`,
        now: options.now,
        fetchImpl,
        lookup,
      }),
    )
  }

  async function named(event: NotificationEvent): Promise<NotificationEvent> {
    if (event.projectName || !options.projectNameOf) return event
    try {
      const projectName = await options.projectNameOf(event.projectId)
      return projectName ? { ...event, projectName } : event
    } catch (error) {
      onError(error)
      return event
    }
  }

  async function dispatchOrThrow(event: NotificationEvent): Promise<void> {
    prune(now())
    const dynamic = options.channelsFor ? await options.channelsFor(event) : []
    const targets = [...options.channels, ...dynamic].filter((channel) =>
      channel.types.includes(event.type),
    )
    let message: Promise<NotificationEvent> | undefined
    for (const channel of targets) {
      const key = `${channel.id}:${event.dedupeKey}`
      const until = suppressedUntil.get(key)
      if (until != null && now() < until) continue
      suppressedUntil.set(key, now() + (event.dedupeWindowMs ?? window))
      try {
        message ??= named(event)
        const result = await deliver(channel, await message)
        if (!result.ok) {
          suppressedUntil.delete(key)
          onError(new Error(failureOf(channel, result)))
        }
      } catch (error) {
        suppressedUntil.delete(key)
        onError(error)
      }
    }
  }
}
