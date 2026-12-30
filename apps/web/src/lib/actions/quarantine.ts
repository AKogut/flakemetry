'use server'

import { getPrismaClient } from '@flakemetry/db'
import { canManage, isQuarantineDecision, recordAudit, setQuarantine } from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

export const setTestQuarantine = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const testId = String(formData.get('testId') ?? '')
  const decision = String(formData.get('decision') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role))
    throw new Error('only owners and admins can change quarantine state')
  if (!isQuarantineDecision(decision)) throw new Error('unknown quarantine decision')

  const outcome = await setQuarantine(prisma, {
    orgId: project.orgId,
    projectId,
    testIdentityId: testId,
    decision,
    reason: String(formData.get('reason') ?? ''),
    userId: user.id,
  })
  if (outcome.status === 'applied') {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'test.quarantine_set',
      target: testId,
      details: { decision },
    })
  }

  revalidatePath(`/projects/${projectId}/tests/${testId}`)
  redirect(`/projects/${projectId}/tests/${testId}`)
}
