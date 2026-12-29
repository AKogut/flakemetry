'use server'

import { getPrismaClient } from '@flakemetry/db'
import {
  canContribute,
  canManage,
  recordAudit,
  recordRcaFeedback,
  setClusterKnownIssue,
} from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'

import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

export const updateClusterKnownIssue = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const testId = String(formData.get('testId') ?? '')
  const clusterId = String(formData.get('clusterId') ?? '')
  const knownIssueRef = String(formData.get('knownIssueRef') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role))
    throw new Error('only owners and admins can mark a cluster as a known issue')

  if (await setClusterKnownIssue(prisma, projectId, clusterId, knownIssueRef)) {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'cluster.known_issue_set',
      target: clusterId,
      details: { knownIssueRef },
    })
  }

  revalidatePath(`/projects/${projectId}/tests/${testId}`)
}

export const submitRcaFeedback = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const testId = String(formData.get('testId') ?? '')
  const reportId = String(formData.get('reportId') ?? '')
  const verdict = String(formData.get('verdict') ?? '')
  const correction = String(formData.get('correction') ?? '')
  if (verdict !== 'helpful' && verdict !== 'unhelpful') throw new Error('unknown verdict')

  const project = await requireProjectAccess(user.id, projectId)
  if (!canContribute(project.role)) throw new Error('viewers cannot leave feedback')

  await recordRcaFeedback(prisma, {
    orgId: project.orgId,
    projectId,
    reportId,
    userId: user.id,
    verdict,
    correction,
  })

  revalidatePath(`/projects/${projectId}/tests/${testId}`)
}
