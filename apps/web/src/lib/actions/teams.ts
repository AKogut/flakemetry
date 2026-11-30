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
  type TeamRefusal,
  updateTeam,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'

import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const TEAM_REFUSAL: Record<TeamRefusal, string> = {
  'not-a-manager': 'only owners and admins can manage teams',
  'empty-name': 'a team needs a name',
  'name-too-long': 'that team name is too long',
  'invalid-handle': 'a CODEOWNERS team looks like @org/team',
  'name-taken': 'a team with that name already exists',
  'handle-taken': 'another team already maps to that CODEOWNERS team',
}

const teamsPath = (projectId: string): string => `/projects/${projectId}/settings/teams`

export const createWorkspaceTeam = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const name = String(formData.get('name') ?? '')
  const handle = String(formData.get('handle') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  const refusal = checkTeam({ actorRole: project.orgRole, name, handle })
  if (refusal) throw new Error(TEAM_REFUSAL[refusal])

  const outcome = await createTeam(prisma, { orgId: project.orgId, name, handle })
  if (outcome.status === 'rejected') throw new Error(TEAM_REFUSAL[outcome.reason])
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'team.created',
    target: outcome.id,
    details: { name: name.trim(), handle: normalizeTeamHandle(handle) },
  })

  revalidatePath(teamsPath(projectId))
}

export const updateWorkspaceTeam = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const teamId = String(formData.get('teamId') ?? '')
  const name = String(formData.get('name') ?? '')
  const handle = String(formData.get('handle') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  const refusal = checkTeam({ actorRole: project.orgRole, name, handle })
  if (refusal) throw new Error(TEAM_REFUSAL[refusal])

  const outcome = await updateTeam(prisma, { orgId: project.orgId, teamId, name, handle })
  if (!outcome) throw new Error(TEAM_MEMBER_REFUSAL['unknown-team'])
  if (outcome.status === 'rejected') throw new Error(TEAM_REFUSAL[outcome.reason])
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'team.updated',
    target: teamId,
    details: { name: name.trim(), handle: normalizeTeamHandle(handle) },
  })

  revalidatePath(teamsPath(projectId))
}

export const deleteWorkspaceTeam = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const teamId = String(formData.get('teamId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error(TEAM_REFUSAL['not-a-manager'])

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

const TEAM_MEMBER_REFUSAL: Record<string, string> = {
  'unknown-team': 'that team is not in this workspace',
  'not-a-member': 'that person is not in this workspace',
}

export const addWorkspaceTeamMember = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const teamId = String(formData.get('teamId') ?? '')
  const userId = String(formData.get('userId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error(TEAM_REFUSAL['not-a-manager'])

  const team = await findTeam(prisma, project.orgId, teamId)
  const outcome = team
    ? await addTeamMember(prisma, { orgId: project.orgId, teamId, userId })
    : 'unknown-team'
  const refusal = TEAM_MEMBER_REFUSAL[outcome]
  if (refusal) throw new Error(refusal)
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
}

export const removeWorkspaceTeamMember = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const teamId = String(formData.get('teamId') ?? '')
  const userId = String(formData.get('userId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) throw new Error(TEAM_REFUSAL['not-a-manager'])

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
