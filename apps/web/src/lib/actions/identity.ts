'use server'

import { getPrismaClient } from '@flakemetry/db'
import {
  canManage,
  mergeIdentities,
  recordAudit,
  splitIdentity,
  unmergeIdentity,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

export const splitTestIdentity = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const testId = String(formData.get('testId') ?? '')
  const fingerprint = String(formData.get('fingerprint') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can split a test identity')

  const outcome = await splitIdentity(prisma, {
    orgId: project.orgId,
    projectId,
    sourceIdentityId: testId,
    fingerprint,
    userId: user.id,
  })

  if (outcome.status !== 'rejected') {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'identity.split',
      target: testId,
    })
  }

  revalidatePath(`/projects/${projectId}/tests/${testId}`)
  if (outcome.status === 'rejected')
    redirect(`/projects/${projectId}/tests/${testId}?split=${encodeURIComponent(outcome.reason)}`)
  redirect(`/projects/${projectId}/tests/${outcome.targetIdentityId}`)
}

export const mergeTestIdentity = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const testId = String(formData.get('testId') ?? '')
  const sourceId = String(formData.get('sourceId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can merge test identities')

  const outcome = await mergeIdentities(prisma, {
    orgId: project.orgId,
    projectId,
    targetIdentityId: testId,
    sourceIdentityId: sourceId,
    userId: user.id,
  })

  if (outcome.status !== 'rejected') {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'identity.merged',
      target: testId,
      ...(outcome.droppedDecision ? { details: { dropped: outcome.droppedDecision } } : {}),
    })
  }

  revalidatePath(`/projects/${projectId}/tests/${testId}`)
  if (outcome.status === 'rejected')
    redirect(`/projects/${projectId}/tests/${testId}?split=${encodeURIComponent(outcome.reason)}`)
  redirect(`/projects/${projectId}/tests/${testId}`)
}

export const unmergeTestIdentity = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const testId = String(formData.get('testId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can undo a merge')

  const outcome = await unmergeIdentity(prisma, {
    orgId: project.orgId,
    projectId,
    targetIdentityId: testId,
    userId: user.id,
  })

  if (outcome.status !== 'rejected') {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'identity.unmerged',
      target: testId,
    })
  }

  revalidatePath(`/projects/${projectId}/tests/${testId}`)
  if (outcome.status === 'rejected')
    redirect(`/projects/${projectId}/tests/${testId}?split=${encodeURIComponent(outcome.reason)}`)
  redirect(`/projects/${projectId}/tests/${testId}`)
}
