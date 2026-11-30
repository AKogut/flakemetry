'use server'

import { getPrismaClient } from '@flakemetry/db'
import { generateWebhookSecret, isEmailAddress, isSafeWebhookUrl } from '@flakemetry/notify'
import { canManage, recordAudit } from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'

import { NOTIFY_EVENTS } from '../notify-events'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const CHANNEL_KINDS = ['slack', 'discord', 'email', 'webhook']

const isValidTarget = (kind: string, target: string): boolean =>
  kind === 'email' ? isEmailAddress(target) : isSafeWebhookUrl(target)

export const createNotificationChannel = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage notifications')

  const kind = String(formData.get('kind') ?? '')
  const target = String(formData.get('target') ?? '').trim()
  const events = NOTIFY_EVENTS.filter((event) => formData.get(`event:${event}`) === 'on')
  if (!CHANNEL_KINDS.includes(kind) || !isValidTarget(kind, target)) {
    throw new Error('a channel needs a kind and a public https webhook URL or email address')
  }

  await prisma.notificationChannel.create({
    data: {
      orgId: project.orgId,
      projectId,
      kind,
      target,
      // Generated here, never taken from the form. A caller-chosen signing secret is one
      // the caller can also forge deliveries with.
      ...(kind === 'webhook' ? { secret: generateWebhookSecret() } : {}),
      events: events.length > 0 ? events : NOTIFY_EVENTS,
    },
  })
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId,
    actorId: user.id,
    action: 'channel.created',
    target: kind,
    details: { events: events.length > 0 ? events : NOTIFY_EVENTS },
  })

  revalidatePath(`/projects/${projectId}/settings/notifications`)
}

export const deleteNotificationChannel = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const channelId = String(formData.get('channelId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage notifications')

  const { count } = await prisma.notificationChannel.deleteMany({
    where: { id: channelId, projectId, source: 'dashboard' },
  })
  if (count > 0) {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'channel.deleted',
      target: channelId,
    })
  }
  revalidatePath(`/projects/${projectId}/settings/notifications`)
}
