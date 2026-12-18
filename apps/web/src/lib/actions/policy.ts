'use server'

import { getPrismaClient } from '@flakemetry/db'
import { isValidRepository } from '@flakemetry/notify'
import {
  canManage,
  recordAudit,
  updateProjectPolicy as persistProjectPolicy,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { type FormState, refuse } from '../form-state'
import { readPolicy } from '../policy-form'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const numberField = (formData: FormData, name: string): number | null => {
  const raw = String(formData.get(name) ?? '').trim()
  return raw === '' ? null : Number(raw)
}

const tristateField = (formData: FormData, name: string): boolean | null => {
  const raw = String(formData.get(name) ?? 'inherit')
  if (raw === 'on') return true
  if (raw === 'off') return false
  return null
}

export const updateProjectPolicy = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can edit policy')

  const reading = readPolicy({
    flakyThreshold: numberField(formData, 'flakyThreshold'),
    minSamples: numberField(formData, 'minSamples'),
    quarantineEnabled: tristateField(formData, 'quarantineEnabled'),
    quarantineCooldownRuns: numberField(formData, 'quarantineCooldownRuns'),
    aiRcaEnabled: tristateField(formData, 'aiRcaEnabled'),
    aiDailyTokenBudget: numberField(formData, 'aiDailyTokenBudget'),
    executionRetentionDays: numberField(formData, 'executionRetentionDays'),
    artifactRetentionDays: numberField(formData, 'artifactRetentionDays'),
    ciMinuteCost: numberField(formData, 'ciMinuteCost'),
    developerHourCost: numberField(formData, 'developerHourCost'),
    investigationMinutes: numberField(formData, 'investigationMinutes'),
    trackerEnabled: tristateField(formData, 'trackerEnabled'),
    trackerAfterDays: numberField(formData, 'trackerAfterDays'),
    trackerRecoveryDays: numberField(formData, 'trackerRecoveryDays'),
    storageMaxExecutions: numberField(formData, 'storageMaxExecutions'),
    storageMaxArtifactMb: numberField(formData, 'storageMaxArtifactMb'),
  })
  if ('errors' in reading) return refuse(formData, reading.errors.join(' '))

  const { changed } = await persistProjectPolicy(prisma, {
    projectId,
    userId: user.id,
    input: reading.input,
  })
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

export const updateProjectRepository = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const raw = String(formData.get('repository') ?? '').trim()
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can set the repository')
  if (raw && !isValidRepository(raw)) {
    return refuse(formData, 'A repository looks like owner/name or gitlab:group/name.')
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
