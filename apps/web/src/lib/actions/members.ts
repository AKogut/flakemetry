'use server'

import { generateToken, getPrismaClient, hashToken } from '@flakemetry/db'
import { isEmailAddress } from '@flakemetry/notify'
import {
  acceptInvitation,
  canManage,
  changeMemberRole,
  checkInvite,
  checkRemoval,
  checkRoleChange,
  countOwners,
  createInvitation,
  type MemberRefusal,
  type MemberRole,
  recordAudit,
  removeMember,
  revokeInvitation,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'

import { publicDashboardUrl } from '../addresses'
import { type FormState, type Refusal, refuse } from '../form-state'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const FORBIDDEN: Partial<Record<MemberRefusal, string>> = {
  'not-a-manager': 'only owners and admins can manage members',
  'owner-only': 'only the workspace owner can do that',
  'unknown-role': 'unknown role',
}

const LAST_OWNER = 'A workspace has to keep at least one owner. Make somebody else an owner first.'
const NOT_IN_WORKSPACE = 'That person is no longer in this workspace.'

const refuseChange = (formData: FormData, refusal: MemberRefusal | null): Refusal | null => {
  if (refusal === null) return null
  if (refusal === 'last-owner') return refuse(formData, LAST_OWNER)
  throw new Error(FORBIDDEN[refusal])
}

const inviteUrl = async (token: string): Promise<string> =>
  `${publicDashboardUrl(process.env, await headers())}/invite/${token}`

export interface NewInvitation {
  link: string | null
  refusal: Refusal | null
}

export const inviteMember = async (
  previous: NewInvitation,
  formData: FormData,
): Promise<NewInvitation> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const email = String(formData.get('email') ?? '')
    .trim()
    .toLowerCase()
  const role = String(formData.get('role') ?? 'member')
  const project = await requireProjectAccess(user.id, projectId)

  refuseChange(formData, checkInvite({ actorRole: project.orgRole, invitedRole: role }))
  if (!isEmailAddress(email)) {
    return {
      link: previous.link,
      refusal: refuse(formData, 'An invitation needs an email address such as teammate@acme.com.'),
    }
  }

  const raw = generateToken()
  await createInvitation(prisma, {
    orgId: project.orgId,
    email,
    role: role as MemberRole,
    invitedBy: user.id,
    tokenHash: hashToken(raw),
  })
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'member.invited',
    target: email,
    details: { role },
  })

  revalidatePath(`/projects/${projectId}/settings/members`)
  return { link: await inviteUrl(raw), refusal: null }
}

export const cancelInvitation = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const invitationId = String(formData.get('invitationId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error('only owners and admins can manage members')

  await revokeInvitation(prisma, project.orgId, invitationId)
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'member.invitation_cancelled',
    target: invitationId,
  })

  revalidatePath(`/projects/${projectId}/settings/members`)
}

export const updateMemberRole = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const userId = String(formData.get('userId') ?? '')
  const newRole = String(formData.get('role') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  const target = await prisma.membership.findFirst({
    where: { orgId: project.orgId, userId },
    select: { role: true },
  })
  if (!target) return refuse(formData, NOT_IN_WORKSPACE)

  const refusal = refuseChange(
    formData,
    checkRoleChange({
      actorRole: project.orgRole,
      targetRole: target.role,
      newRole,
      ownerCount: await countOwners(prisma, project.orgId),
    }),
  )
  if (refusal) return refusal

  await changeMemberRole(prisma, project.orgId, userId, newRole as MemberRole)
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'member.role_changed',
    target: userId,
    details: { from: target.role, to: newRole },
  })

  revalidatePath(`/projects/${projectId}/settings/members`)
  return null
}

export const removeMemberFromWorkspace = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const userId = String(formData.get('userId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  const target = await prisma.membership.findFirst({
    where: { orgId: project.orgId, userId },
    select: { role: true },
  })
  if (!target) return refuse(formData, NOT_IN_WORKSPACE)

  const refusal = refuseChange(
    formData,
    checkRemoval({
      actorRole: project.orgRole,
      targetRole: target.role,
      ownerCount: await countOwners(prisma, project.orgId),
    }),
  )
  if (refusal) return refusal

  await removeMember(prisma, project.orgId, userId)
  await prisma.projectGrant.deleteMany({ where: { orgId: project.orgId, userId } })
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'member.removed',
    target: userId,
    details: { role: target.role },
  })

  // Removing themselves means they can no longer read this page.
  if (userId === user.id) redirect('/projects')
  revalidatePath(`/projects/${projectId}/settings/members`)
  return null
}

export const acceptInvite = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const token = String(formData.get('token') ?? '')

  const outcome = await acceptInvitation(prisma, { tokenHash: hashToken(token), userId: user.id })
  if (outcome.status === 'rejected') {
    redirect(`/invite/${encodeURIComponent(token)}?error=${outcome.reason}`)
  }
  if (outcome.status === 'joined') {
    await recordAudit(prisma, {
      orgId: outcome.orgId,
      actorId: user.id,
      action: 'member.joined',
      target: user.id,
      details: { role: outcome.role },
    })
  }

  redirect('/projects')
}
