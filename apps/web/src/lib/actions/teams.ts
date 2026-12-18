'use server'

import { getPrismaClient } from '@flakemetry/db'
import {
  addTeamMember,
  canManage,
  checkTeam,
  createTeam,
  deleteTeam,
  findTeam,
  normalizeTeamHandle,
  recordAudit,
  removeTeamMember,
  TEAM_NAME_MAX,
  type TeamRefusal,
  updateTeam,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'

import { type FormState, refuse } from '../form-state'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const NOT_A_MANAGER = 'only owners and admins can manage teams'

const TEAM_REFUSAL: Record<Exclude<TeamRefusal, 'not-a-manager'>, string> = {
  'empty-name': 'A team needs a name with at least one letter from a to z or a digit.',
  'name-too-long': `A team name can have ${TEAM_NAME_MAX} characters at most.`,
  'invalid-handle': 'A CODEOWNERS team looks like @org/team.',
  'name-taken': 'A team with that name already exists.',
  'handle-taken': 'Another team already uses that CODEOWNERS team.',
}

const TEAM_MEMBER_REFUSAL = {
  'unknown-team': 'That team is no longer in this workspace.',
  'not-a-member': 'That person is no longer in this workspace.',
}

const teamsPath = (projectId: string): string => `/projects/${projectId}/settings/teams`

export const createWorkspaceTeam = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const name = String(formData.get('name') ?? '')
  const handle = String(formData.get('handle') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  const refusal = checkTeam({ actorRole: project.orgRole, name, handle })
  if (refusal === 'not-a-manager') throw new Error(NOT_A_MANAGER)
  if (refusal) return refuse(formData, TEAM_REFUSAL[refusal])

  const outcome = await createTeam(prisma, { orgId: project.orgId, name, handle })
  if (outcome.status === 'rejected') return refuse(formData, TEAM_REFUSAL[outcome.reason])
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'team.created',
    target: outcome.id,
    details: { name: name.trim(), handle: normalizeTeamHandle(handle) },
  })

  revalidatePath(teamsPath(projectId))
  return null
}

export const updateWorkspaceTeam = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const teamId = String(formData.get('teamId') ?? '')
  const name = String(formData.get('name') ?? '')
  const handle = String(formData.get('handle') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  const refusal = checkTeam({ actorRole: project.orgRole, name, handle })
  if (refusal === 'not-a-manager') throw new Error(NOT_A_MANAGER)
  if (refusal) return refuse(formData, TEAM_REFUSAL[refusal])

  const outcome = await updateTeam(prisma, { orgId: project.orgId, teamId, name, handle })
  if (!outcome) return refuse(formData, TEAM_MEMBER_REFUSAL['unknown-team'])
  if (outcome.status === 'rejected') return refuse(formData, TEAM_REFUSAL[outcome.reason])
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'team.updated',
    target: teamId,
    details: { name: name.trim(), handle: normalizeTeamHandle(handle) },
  })

  revalidatePath(teamsPath(projectId))
  return null
}

export const deleteWorkspaceTeam = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const teamId = String(formData.get('teamId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error(NOT_A_MANAGER)

  const team = await findTeam(prisma, project.orgId, teamId)
  if (team && (await deleteTeam(prisma, project.orgId, teamId))) {
    await recordAudit(prisma, {
      orgId: project.orgId,
      actorId: user.id,
      action: 'team.deleted',
      target: teamId,
      details: { name: team.name },
    })
  }

  revalidatePath(teamsPath(projectId))
}

export const addWorkspaceTeamMember = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const teamId = String(formData.get('teamId') ?? '')
  const userId = String(formData.get('userId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error(NOT_A_MANAGER)

  const team = await findTeam(prisma, project.orgId, teamId)
  const outcome = team
    ? await addTeamMember(prisma, { orgId: project.orgId, teamId, userId })
    : 'unknown-team'
  if (outcome === 'unknown-team' || outcome === 'not-a-member') {
    return refuse(formData, TEAM_MEMBER_REFUSAL[outcome])
  }
  if (outcome === 'added') {
    await recordAudit(prisma, {
      orgId: project.orgId,
      actorId: user.id,
      action: 'team.member_added',
      target: userId,
      details: { teamId, team: team?.name },
    })
  }

  revalidatePath(teamsPath(projectId))
  return null
}

export const removeWorkspaceTeamMember = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const teamId = String(formData.get('teamId') ?? '')
  const userId = String(formData.get('userId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error(NOT_A_MANAGER)

  const team = await findTeam(prisma, project.orgId, teamId)
  if (team && (await removeTeamMember(prisma, { orgId: project.orgId, teamId, userId }))) {
    await recordAudit(prisma, {
      orgId: project.orgId,
      actorId: user.id,
      action: 'team.member_removed',
      target: userId,
      details: { teamId, team: team.name },
    })
  }

  revalidatePath(teamsPath(projectId))
}
