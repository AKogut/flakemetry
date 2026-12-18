'use server'

import { getPrismaClient } from '@flakemetry/db'
import {
  canManage,
  checkGrant,
  checkTeamGrant,
  findTeam,
  type GrantRefusal,
  type MemberRole,
  recordAudit,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'

import { type FormState, refuse } from '../form-state'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

export const setProjectRestricted = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const restricted = formData.get('restricted') === 'on'
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error('only owners and admins can restrict a project')

  await prisma.project.update({
    where: { id: projectId },
    data: restricted ? { restricted, public: false } : { restricted },
  })
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId,
    actorId: user.id,
    action: restricted ? 'project.restricted' : 'project.opened',
  })

  revalidatePath(`/projects/${projectId}/settings/members`)
}

export const setProjectPublic = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const isPublic = formData.get('public') === 'on'
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error('only owners and admins can publish a project')
  if (isPublic && project.restricted) {
    return refuse(
      formData,
      'A restricted project cannot be public. Open it to the workspace first.',
    )
  }

  await prisma.project.update({ where: { id: projectId }, data: { public: isPublic } })
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId,
    actorId: user.id,
    action: isPublic ? 'project.published' : 'project.unpublished',
  })

  revalidatePath(`/projects/${projectId}/settings/members`)
  return null
}

const NOT_A_MANAGER = 'only owners and admins can grant access to a project'

const GRANT_REFUSAL: Record<Exclude<GrantRefusal, 'not-a-manager'>, string> = {
  'unknown-role': 'A project grant is member or viewer.',
  'not-a-member': 'That person is no longer in this workspace.',
  'already-has-access': 'Owners and admins can already open every project.',
  'unknown-team': 'That team is no longer in this workspace.',
}

const grantTarget = (formData: FormData): { userId: string } | { teamId: string } => {
  const teamId = String(formData.get('teamId') ?? '')
  if (teamId !== '') return { teamId }
  return { userId: String(formData.get('userId') ?? '') }
}

export const grantProjectAccess = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const role = String(formData.get('role') ?? 'viewer')
  const target = grantTarget(formData)
  const project = await requireProjectAccess(user.id, projectId)

  if ('teamId' in target) {
    const team = await findTeam(prisma, project.orgId, target.teamId)
    const refusal = checkTeamGrant({
      actorRole: project.orgRole,
      teamExists: team !== null,
      grantRole: role,
    })
    if (refusal === 'not-a-manager') throw new Error(NOT_A_MANAGER)
    if (refusal) return refuse(formData, GRANT_REFUSAL[refusal])

    await prisma.projectGrant.upsert({
      where: { projectId_teamId: { projectId, teamId: target.teamId } },
      create: {
        orgId: project.orgId,
        projectId,
        teamId: target.teamId,
        role: role as MemberRole,
        grantedBy: user.id,
      },
      update: { role: role as MemberRole, grantedBy: user.id },
    })
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'project.access_granted',
      target: target.teamId,
      details: { role, team: team?.name },
    })
  } else {
    const member = await prisma.membership.findFirst({
      where: { orgId: project.orgId, userId: target.userId },
      select: { role: true },
    })
    const refusal = checkGrant({
      actorRole: project.orgRole,
      targetOrgRole: member?.role ?? null,
      grantRole: role,
    })
    if (refusal === 'not-a-manager') throw new Error(NOT_A_MANAGER)
    if (refusal) return refuse(formData, GRANT_REFUSAL[refusal])

    await prisma.projectGrant.upsert({
      where: { projectId_userId: { projectId, userId: target.userId } },
      create: {
        orgId: project.orgId,
        projectId,
        userId: target.userId,
        role: role as MemberRole,
        grantedBy: user.id,
      },
      update: { role: role as MemberRole, grantedBy: user.id },
    })
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'project.access_granted',
      target: target.userId,
      details: { role },
    })
  }

  revalidatePath(`/projects/${projectId}/settings/members`)
  return null
}

export const revokeProjectAccess = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const target = grantTarget(formData)
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error(NOT_A_MANAGER)

  const { count } = await prisma.projectGrant.deleteMany({
    where: { projectId, orgId: project.orgId, ...target },
  })
  if (count > 0) {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'project.access_revoked',
      target: 'teamId' in target ? target.teamId : target.userId,
    })
  }

  revalidatePath(`/projects/${projectId}/settings/members`)
}
