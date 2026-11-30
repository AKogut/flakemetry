'use server'

import { randomUUID } from 'node:crypto'

import { getPrismaClient } from '@flakemetry/db'
import { canManage, recordAudit } from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

export const rotateBadgeToken = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage badges')

  // Rotating invalidates every README already pointing at the old one, which is the point:
  // the token is a public capability, so revoking it has to be possible.
  await prisma.project.update({
    where: { id: projectId },
    data: { badgeToken: `bdg_${randomUUID()}` },
  })
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId,
    actorId: user.id,
    action: 'badges.rotated',
  })

  revalidatePath(`/projects/${projectId}/settings/badges`)
  redirect(`/projects/${projectId}/settings/badges`)
}

export const disableBadges = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage badges')

  await prisma.project.update({ where: { id: projectId }, data: { badgeToken: null } })
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId,
    actorId: user.id,
    action: 'badges.disabled',
  })

  revalidatePath(`/projects/${projectId}/settings/badges`)
  redirect(`/projects/${projectId}/settings/badges`)
}
