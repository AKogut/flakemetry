import type { PrismaClient } from '@flakemetry/db'
import {
  type Attempt,
  type Channel,
  type ChannelKind,
  isNotificationType,
  NOTIFICATION_TYPES,
  type NotificationType,
} from '@flakemetry/notify'
import { recordChannelAttempt } from '@flakemetry/queries'

import type { ProjectChannelLoader, ProjectNameLoader } from './notify'

const CHANNEL_KINDS: readonly string[] = [
  'slack',
  'discord',
  'teams',
  'email',
  'webhook',
] satisfies ChannelKind[]

export const isChannelKind = (kind: string): kind is ChannelKind => CHANNEL_KINDS.includes(kind)

export interface ChannelRow {
  id: string
  kind: string
  target: string
  events: string[]
  secret?: string | null
}

const ROW_ID = 'db:'

export const toChannel = (row: ChannelRow): Channel => {
  const types = row.events.filter(isNotificationType) as NotificationType[]
  return {
    id: `${ROW_ID}${row.id}`,
    kind: row.kind as ChannelKind,
    webhookUrl: row.target,
    types: types.length > 0 ? types : NOTIFICATION_TYPES,
    ...(row.secret ? { secret: row.secret } : {}),
  }
}

export const mapChannelRows = (rows: readonly ChannelRow[]): Channel[] =>
  rows
    // A webhook channel with no secret cannot be signed, and sending it unsigned would be
    // worse than not sending it: the receiver would have no way to tell it came from here.
    .filter(
      (row) =>
        isChannelKind(row.kind) &&
        row.target.length > 0 &&
        (row.kind !== 'webhook' || Boolean(row.secret)),
    )
    .map(toChannel)

export const createAttemptRecorder =
  (prisma: PrismaClient) =>
  async (channel: Channel, { failure }: Attempt): Promise<void> => {
    if (!channel.id.startsWith(ROW_ID)) return
    await recordChannelAttempt(prisma, { channelId: channel.id.slice(ROW_ID.length), failure })
  }

export const createProjectNameLoader =
  (prisma: PrismaClient): ProjectNameLoader =>
  async (projectId) => {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true },
    })
    return project?.name ?? null
  }

const CACHE_TTL_MS = 60_000

export const createProjectChannelLoader = (
  prisma: PrismaClient,
  ttlMs: number = CACHE_TTL_MS,
): ProjectChannelLoader => {
  const cache = new Map<string, { at: number; channels: Channel[] }>()
  return async (projectId) => {
    const cached = cache.get(projectId)
    const at = Date.now()
    if (cached && at - cached.at < ttlMs) return cached.channels
    const rows = await prisma.notificationChannel.findMany({
      where: { projectId, enabled: true },
      select: { id: true, kind: true, target: true, events: true, secret: true },
    })
    const channels = mapChannelRows(rows)
    cache.set(projectId, { at, channels })
    return channels
  }
}
