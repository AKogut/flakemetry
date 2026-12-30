import { type LabeledTest, testLabel } from '@flakemetry/contracts'
import {
  asCode,
  type Channel,
  createDispatcher,
  createSmtpSender,
  type DispatcherOptions,
  type EmailSender,
  isNotificationType,
  NOTIFICATION_TYPES,
  type NotificationEvent,
  type NotificationType,
  parseSmtpConfig,
} from '@flakemetry/notify'

import type { EventBus } from './events'

const DAY_MS = 24 * 60 * 60 * 1000

const parseTypes = (raw: string | undefined): readonly NotificationType[] => {
  if (!raw) return NOTIFICATION_TYPES
  const types = raw
    .split(',')
    .map((value) => value.trim())
    .filter(isNotificationType)
  return types.length > 0 ? types : NOTIFICATION_TYPES
}

const buildChannels = (env: Record<string, string | undefined>): Channel[] => {
  const types = parseTypes(env.FLAKEMETRY_NOTIFY_EVENTS)
  const channels: Channel[] = []
  if (env.FLAKEMETRY_SLACK_WEBHOOK) {
    channels.push({ id: 'slack', kind: 'slack', webhookUrl: env.FLAKEMETRY_SLACK_WEBHOOK, types })
  }
  if (env.FLAKEMETRY_DISCORD_WEBHOOK) {
    channels.push({
      id: 'discord',
      kind: 'discord',
      webhookUrl: env.FLAKEMETRY_DISCORD_WEBHOOK,
      types,
    })
  }
  return channels
}

export type ProjectChannelLoader = (projectId: string) => Promise<Channel[]>

export type ProjectNameLoader = (projectId: string) => Promise<string | null>

export const emailSenderFrom = (
  env: Record<string, string | undefined>,
): EmailSender | undefined => {
  const smtp = parseSmtpConfig(env)
  return smtp ? createSmtpSender(smtp) : undefined
}

export const dashboardFrom = (env: Record<string, string | undefined>): string | null =>
  (env.FLAKEMETRY_DASHBOARD_URL ?? '').replace(/\/+$/, '') || null

export const logNotifyError = (error: unknown): void => {
  process.stderr.write(`notify: ${error instanceof Error ? error.message : String(error)}\n`)
}

const ANALYSES_HELD_MS = 60_000

interface Held {
  events: NotificationEvent[]
  timer: NodeJS.Timeout
}

const testName = (test: LabeledTest & { suite: string }): string =>
  asCode([test.suite, testLabel(test)].filter(Boolean).join(' › '))

export const startNotifications = (
  events: EventBus,
  env: Record<string, string | undefined> = process.env,
  loadProjectChannels?: ProjectChannelLoader,
  loadProjectName?: ProjectNameLoader,
  onAttempt?: DispatcherOptions['onAttempt'],
  fetchImpl?: typeof fetch,
): (() => Promise<void>) | null => {
  const channels = buildChannels(env)
  const sendEmail = emailSenderFrom(env)
  if (sendEmail && env.FLAKEMETRY_EMAIL_TO) {
    channels.push({
      id: 'email',
      kind: 'email',
      webhookUrl: env.FLAKEMETRY_EMAIL_TO,
      types: parseTypes(env.FLAKEMETRY_NOTIFY_EVENTS),
    })
  }
  if (channels.length === 0 && !loadProjectChannels) return null

  const dashboardUrl = dashboardFrom(env)
  const dispatcher = createDispatcher({
    channels,
    channelsFor: loadProjectChannels ? (event) => loadProjectChannels(event.projectId) : undefined,
    projectNameOf: loadProjectName,
    projectUrlOf: (projectId) =>
      dashboardUrl ? `${dashboardUrl}/projects/${projectId}/flaky` : null,
    sendEmail,
    onError: logNotifyError,
    onAttempt,
    fetchImpl,
  })
  const sending = new Set<Promise<unknown>>()
  const held = new Map<string, Held>()
  const release = (key: string): void => {
    const group = held.get(key)
    if (!group) return
    held.delete(key)
    clearTimeout(group.timer)
    const sent: Promise<unknown> = dispatcher
      .dispatchAll(group.events)
      .catch(logNotifyError)
      .finally(() => sending.delete(sent))
    sending.add(sent)
  }
  const keyOf = (type: NotificationEvent['type'], projectId: string): string =>
    `${type}:${projectId}`
  const send = (event: NotificationEvent): void => {
    const key = keyOf(event.type, event.projectId)
    const group = held.get(key)
    if (group) {
      group.events.push(event)
      return
    }
    const wait = event.type === 'rca_ready' ? ANALYSES_HELD_MS : 0
    held.set(key, { events: [event], timer: setTimeout(() => release(key), wait) })
  }
  const testUrl = (projectId: string, testId: string): string | null =>
    dashboardUrl ? `${dashboardUrl}/projects/${projectId}/tests/${testId}` : null

  events.on('flaky.detected', (payload) => {
    send({
      type: 'flaky_detected',
      projectId: payload.projectId,
      heading: 'New flaky test detected',
      summary: `${testName(payload)} is now flaky (score ${payload.score.toFixed(2)})`,
      url: testUrl(payload.projectId, payload.testIdentityId),
      fields: [
        ...(payload.suite ? [{ label: 'Suite', value: payload.suite }] : []),
        { label: 'File', value: payload.filePath },
        { label: 'Score', value: payload.score.toFixed(2) },
      ],
      dedupeKey: `flaky_detected:${payload.testIdentityId}`,
    })
  })

  events.on('ai.budget.spent', (payload) => {
    send({
      type: 'ai_budget_spent',
      projectId: payload.projectId,
      heading: 'AI budget spent for today',
      summary: `Root-cause analysis is paused until tomorrow — ${payload.spent.toLocaleString()} of ${payload.budget.toLocaleString()} tokens used today.`,
      fields: [
        { label: 'Spent', value: payload.spent.toLocaleString() },
        { label: 'Budget', value: payload.budget.toLocaleString() },
      ],
      // Once per project per day. The budget is checked on every run, and a suite that
      // keeps failing would otherwise send one of these for each of them.
      dedupeKey: `ai_budget_spent:${payload.projectId}:${new Date().toISOString().slice(0, 10)}`,
      dedupeWindowMs: DAY_MS,
    })
  })

  events.on('quarantine.changed', (payload) => {
    send({
      type: 'quarantine_changed',
      projectId: payload.projectId,
      heading: payload.quarantined ? 'Test quarantined' : 'Test released from quarantine',
      summary: `${testName(payload)} was ${
        payload.quarantined ? 'quarantined' : 'released from quarantine'
      }${payload.reason ? ` — ${payload.reason}` : ''}`,
      url: testUrl(payload.projectId, payload.testIdentityId),
      dedupeKey: `quarantine_changed:${payload.testIdentityId}:${payload.quarantined}`,
    })
  })

  events.on('suite.regressed', (payload) => {
    const pct = (value: number) => `${Math.round(value * 100)}%`
    send({
      type: 'suite_regressed',
      projectId: payload.projectId,
      heading: 'Suite health regression',
      summary: `${asCode(payload.suite)} fail rate rose to ${pct(payload.failRate)} (baseline ${pct(payload.baselineFailRate)}) across ${payload.total} executions`,
      url: dashboardUrl ? `${dashboardUrl}/projects/${payload.projectId}/suite-health` : null,
      fields: [
        { label: 'Suite', value: payload.suite },
        { label: 'Fail rate', value: pct(payload.failRate) },
        { label: 'Baseline', value: pct(payload.baselineFailRate) },
      ],
      dedupeKey: `suite_regressed:${payload.projectId}:${payload.suite}:${payload.day}`,
    })
  })

  events.on('suite.slowed', (payload) => {
    const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`
    send({
      type: 'suite_slowed',
      projectId: payload.projectId,
      heading: 'Suite duration regression',
      summary: `${asCode(payload.suite)} average duration rose to ${secs(payload.avgDurationMs)} (baseline ${secs(payload.baselineDurationMs)}) across ${payload.total} executions`,
      url: dashboardUrl ? `${dashboardUrl}/projects/${payload.projectId}/suite-health` : null,
      fields: [
        { label: 'Suite', value: payload.suite },
        { label: 'Avg duration', value: secs(payload.avgDurationMs) },
        { label: 'Baseline', value: secs(payload.baselineDurationMs) },
      ],
      dedupeKey: `suite_slowed:${payload.projectId}:${payload.suite}:${payload.day}`,
    })
  })

  events.on('rca.created', (payload) => {
    send({
      type: 'rca_ready',
      projectId: payload.projectId,
      heading: 'Root-cause analysis ready',
      summary: `AI root-cause analysis generated for a failure signature that had none (${payload.model})`,
      url: dashboardUrl ? `${dashboardUrl}/projects/${payload.projectId}/flaky` : null,
      dedupeKey: `rca_ready:${payload.signatureId}`,
    })
  })

  events.on('run.processed', ({ projectId }) => release(keyOf('rca_ready', projectId)))

  return async () => {
    for (const key of [...held.keys()]) release(key)
    await Promise.all(sending)
  }
}
