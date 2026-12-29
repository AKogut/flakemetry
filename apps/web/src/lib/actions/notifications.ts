'use server'

import { getPrismaClient } from '@flakemetry/db'
import {
  generateWebhookSecret,
  isEmailAddress,
  isSafeWebhookUrl,
  MAX_TARGET_LENGTH,
} from '@flakemetry/notify'
import {
  canManage,
  CHANNEL_TEST_PAUSE_SECONDS,
  recordAudit,
  requestChannelTest,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'

import { type FormState, refuse } from '../form-state'
import { isId } from '../ids'
import { NOTIFY_EVENTS } from '../notify-events'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const CHANNEL_KINDS = ['slack', 'discord', 'teams', 'email', 'webhook']

const refuseTarget = (kind: string, target: string): string | null => {
  if (!CHANNEL_KINDS.includes(kind)) return 'Choose what kind of channel this is.'
  if (target.length > MAX_TARGET_LENGTH) {
    return `The address must not be longer than ${MAX_TARGET_LENGTH} characters.`
  }
  if (kind === 'email') {
    return isEmailAddress(target) ? null : 'An email channel needs an address such as qa@acme.com.'
  }
  return isSafeWebhookUrl(target)
    ? null
    : 'The webhook address has to start with https:// and be reachable from the internet. Addresses inside a private network or with a password in them are not allowed.'
}

export const createNotificationChannel = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage notifications')

  const kind = String(formData.get('kind') ?? '')
  const target = String(formData.get('target') ?? '').trim()
  const events = NOTIFY_EVENTS.filter((event) => formData.get(`event:${event}`) === 'on')
  const refusal = refuseTarget(kind, target)
  if (refusal) return refuse(formData, refusal)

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
  return null
}

export const testNotificationChannel = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const channelId = String(formData.get('channelId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage notifications')

  const channel = isId(channelId)
    ? await prisma.notificationChannel.findFirst({
        where: { id: channelId, projectId },
        select: { kind: true },
      })
    : null
  if (!channel) return refuse(formData, 'This channel is no longer in the project.')
  if (!(await requestChannelTest(prisma, { projectId, channelId }))) {
    return refuse(formData, `Wait ${CHANNEL_TEST_PAUSE_SECONDS} seconds between two tests.`)
  }
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId,
    actorId: user.id,
    action: 'channel.tested',
    target: channel.kind,
    details: { channel: channelId },
  })

  const page = `/projects/${projectId}/settings/notifications`
  revalidatePath(page)
  const isSentByScript = (await headers()).has('next-action')
  if (!isSentByScript) redirect(page)
  return null
}

export const deleteNotificationChannel = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const channelId = String(formData.get('channelId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage notifications')

  const channel = await prisma.notificationChannel.findFirst({
    where: { id: channelId, projectId, source: 'dashboard' },
    select: { kind: true },
  })
  const { count } = await prisma.notificationChannel.deleteMany({
    where: { id: channelId, projectId, source: 'dashboard' },
  })
  if (count > 0) {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'channel.deleted',
      target: channel?.kind ?? channelId,
    })
  }
  revalidatePath(`/projects/${projectId}/settings/notifications`)
}
