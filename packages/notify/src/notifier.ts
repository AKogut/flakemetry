import { digestOf, MAX_SEPARATE_MESSAGES } from './digest'
import { formatDiscord } from './discord'
import { type EmailSender, formatEmail } from './email'
import { createLimit } from './limit'
import type { NotificationEvent, NotificationType } from './message'
import { deliverWebhook, type Lookup, postToPublicUrl, type WebhookDelivery } from './outbound'
import { NO_SECRET_REASON, NO_SMTP_REASON, UNKNOWN_REASON } from './reason'
import { formatSlack } from './slack'
import { overLimit } from './target'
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
  reason?: string
}

export interface Attempt {
  failure: string | null
}

export type NotificationSender = (url: string, payload: unknown) => Promise<SendResult>

export interface DispatcherOptions {
  channels: readonly Channel[]
  channelsFor?: (event: NotificationEvent) => Promise<readonly Channel[]>
  projectNameOf?: (projectId: string) => Promise<string | null>
  projectUrlOf?: (projectId: string) => string | null
  send?: NotificationSender
  sendEmail?: EmailSender
  now?: () => number
  dedupeWindowMs?: number
  onError?: (error: unknown) => void
  onAttempt?: (channel: Channel, attempt: Attempt) => void | Promise<void>
  fetchImpl?: typeof fetch
  lookup?: Lookup
}

export interface Dispatcher {
  dispatch: (event: NotificationEvent) => Promise<void>
  dispatchAll: (events: readonly NotificationEvent[]) => Promise<void>
  sendTo: (channel: Channel, event: NotificationEvent) => Promise<Attempt>
}

const toSendResult = ({ ok, status, error, reason }: WebhookDelivery): SendResult => ({
  ok,
  status: status ?? 0,
  ...(status === undefined && error ? { error } : {}),
  ...(reason ? { reason } : {}),
})

const failureOf = (channel: Channel, result: SendResult): string =>
  result.error
    ? `${channel.kind} channel ${channel.id} got nothing: ${result.error}`
    : `${channel.kind} channel ${channel.id} returned ${result.status}`

const format = (channel: Channel, event: NotificationEvent): unknown => {
  if (channel.kind === 'slack') return formatSlack(event)
  if (channel.kind === 'teams') return formatTeams(event)
  return formatDiscord(event)
}

const MAX_DELIVERIES_AT_ONCE = 20
const MAX_DELIVERIES_OF_A_PROJECT = 5

const defaultEmailSender: EmailSender = async () => ({
  ok: false,
  status: 0,
  error: 'an email channel requires SMTP configuration',
  reason: NO_SMTP_REASON,
})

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
  const limited = createLimit(MAX_DELIVERIES_AT_ONCE, MAX_DELIVERIES_OF_A_PROJECT)

  const prune = (at: number): void => {
    for (const [key, until] of suppressedUntil) {
      if (until <= at) suppressedUntil.delete(key)
    }
  }

  const dispatchAll: Dispatcher['dispatchAll'] = async (events) => {
    // Callers fire this without awaiting, so a rejection here would surface as an
    // unhandled rejection and take the process down. Loading channels can fail —
    // it reads the database — so nothing in here is allowed to escape.
    try {
      await dispatchOrThrow(events)
    } catch (error) {
      onError(error)
    }
  }

  return {
    dispatchAll,
    dispatch: (event) => dispatchAll([event]),
    async sendTo(channel, event) {
      return attempt(channel, await named(event, () => nameOf(event.projectId)))
    },
  }

  /**
   * A webhook channel also goes out signed, with an HMAC the receiver can check. Every URL
   * here is typed by a user or synced by a CI job, so Slack, Discord and Teams take the same
   * path of DNS verification and no redirects.
   */
  async function deliver(channel: Channel, event: NotificationEvent): Promise<SendResult> {
    const refusal = overLimit(channel.kind, channel.webhookUrl)
    if (refusal) return { ok: false, status: 0, error: refusal, reason: refusal }

    if (channel.kind === 'email') return sendEmail(channel.webhookUrl, formatEmail(event))
    if (channel.kind !== 'webhook') return send(channel.webhookUrl, format(channel, event))

    if (!channel.secret) {
      return { ok: false, status: 0, error: 'it has no signing secret', reason: NO_SECRET_REASON }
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

  async function attempt(channel: Channel, event: NotificationEvent): Promise<Attempt> {
    try {
      const result = await limited(event.projectId, () => deliver(channel, event))
      if (result.ok) return { failure: null }
      onError(new Error(failureOf(channel, result)))
      return { failure: result.reason ?? UNKNOWN_REASON }
    } catch (error) {
      onError(error)
      return { failure: UNKNOWN_REASON }
    }
  }

  async function report(channel: Channel, made: Attempt): Promise<void> {
    try {
      await options.onAttempt?.(channel, made)
    } catch (error) {
      onError(error)
    }
  }

  async function named(
    event: NotificationEvent,
    name: () => Promise<string | undefined>,
  ): Promise<NotificationEvent> {
    const projectName = event.projectName ?? (await name())
    return projectName ? { ...event, projectName } : event
  }

  async function nameOf(projectId: string): Promise<string | undefined> {
    try {
      return (await options.projectNameOf?.(projectId)) ?? undefined
    } catch (error) {
      onError(error)
      return undefined
    }
  }

  function claim(channel: Channel, event: NotificationEvent): boolean {
    const key = `${channel.id}:${event.dedupeKey}`
    const until = suppressedUntil.get(key)
    if (until != null && now() < until) return false
    suppressedUntil.set(key, now() + (event.dedupeWindowMs ?? window))
    return true
  }

  async function sendCovering(
    channel: Channel,
    event: NotificationEvent,
    covered: readonly NotificationEvent[],
  ): Promise<void> {
    const made = await attempt(channel, event)
    if (made.failure !== null) {
      for (const { dedupeKey } of covered) suppressedUntil.delete(`${channel.id}:${dedupeKey}`)
    }
    void report(channel, made)
  }

  async function dispatchOrThrow(events: readonly NotificationEvent[]): Promise<void> {
    const [first] = events
    if (!first) return
    prune(now())
    const dynamic = options.channelsFor ? await options.channelsFor(first) : []
    const targets = [...options.channels, ...dynamic].filter((channel) =>
      (channel.types as readonly string[]).includes(first.type),
    )
    let read: Promise<string | undefined> | undefined
    const name = () => (read ??= nameOf(first.projectId))
    await Promise.all(
      targets.map(async (channel) => {
        const fresh = events.filter((event) => claim(channel, event))
        if (fresh.length <= MAX_SEPARATE_MESSAGES) {
          await Promise.all(
            fresh.map(async (event) => sendCovering(channel, await named(event, name), [event])),
          )
          return
        }
        const digest = digestOf(
          fresh as [NotificationEvent, ...NotificationEvent[]],
          options.projectUrlOf?.(first.projectId) ?? null,
        )
        await sendCovering(channel, await named(digest, name), fresh)
      }),
    )
  }
}
