'use server'

import { projectPolicyInputSchema } from '@flakemetry/contracts'
import { getPrismaClient } from '@flakemetry/db'
import { isValidRepository } from '@flakemetry/notify'
import {
  canManage,
  recordAudit,
  updateProjectPolicy as persistProjectPolicy,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const numberField = (formData: FormData, name: string, integer: boolean): number | null => {
  const raw = String(formData.get(name) ?? '').trim()
  if (raw === '') return null
  const value = integer ? Number.parseInt(raw, 10) : Number(raw)
  return Number.isFinite(value) ? value : null
}

const tristateField = (formData: FormData, name: string): boolean | null => {
  const raw = String(formData.get(name) ?? 'inherit')
  if (raw === 'on') return true
  if (raw === 'off') return false
  return null
}

export const updateProjectPolicy = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can edit policy')

  const input = projectPolicyInputSchema.parse({
    flakyThreshold: numberField(formData, 'flakyThreshold', false),
    minSamples: numberField(formData, 'minSamples', true),
    quarantineEnabled: tristateField(formData, 'quarantineEnabled'),
    quarantineCooldownRuns: numberField(formData, 'quarantineCooldownRuns', true),
    aiRcaEnabled: tristateField(formData, 'aiRcaEnabled'),
    aiDailyTokenBudget: numberField(formData, 'aiDailyTokenBudget', true),
    executionRetentionDays: numberField(formData, 'executionRetentionDays', true),
    artifactRetentionDays: numberField(formData, 'artifactRetentionDays', true),
    ciMinuteCost: numberField(formData, 'ciMinuteCost', false),
    developerHourCost: numberField(formData, 'developerHourCost', false),
    investigationMinutes: numberField(formData, 'investigationMinutes', true),
    trackerEnabled: tristateField(formData, 'trackerEnabled'),
    trackerAfterDays: numberField(formData, 'trackerAfterDays', true),
    trackerRecoveryDays: numberField(formData, 'trackerRecoveryDays', true),
    storageMaxExecutions: numberField(formData, 'storageMaxExecutions', true),
    storageMaxArtifactMb: numberField(formData, 'storageMaxArtifactMb', true),
  })

  const { changed } = await persistProjectPolicy(prisma, { projectId, userId: user.id, input })
  if (changed.length > 0) {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'policy.updated',
      details: { fields: changed },
    })
  }

  revalidatePath(`/projects/${projectId}/settings/policy`)
  redirect(`/projects/${projectId}/settings/policy?saved=${changed.length}`)
}

export const updateProjectRepository = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const raw = String(formData.get('repository') ?? '').trim()
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can set the repository')
  if (raw && !isValidRepository(raw)) {
    throw new Error('repository must look like owner/name or gitlab:group/name')
  }

  await prisma.project.update({
    where: { id: projectId },
    data: { repository: raw ? raw : null },
  })
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId,
    actorId: user.id,
    action: 'project.repository_set',
    target: raw || null,
  })

  revalidatePath(`/projects/${projectId}/settings/policy`)
  redirect(`/projects/${projectId}/settings/policy?repository=saved`)
}
