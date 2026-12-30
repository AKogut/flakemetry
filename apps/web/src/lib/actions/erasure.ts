'use server'

import { getPrismaClient } from '@flakemetry/db'
import { recordAudit, requestErasure } from '@flakemetry/queries'
import { orgArtifactPrefix, projectArtifactPrefix } from '@flakemetry/storage'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { checkErasureRequest } from '../erasure-guard'
import { type FormState, type Refusal, refuse } from '../form-state'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const refuseErasure = (
  formData: FormData,
  { subject, role, expected }: { subject: string; role: string; expected: string },
): Refusal | null => {
  const refusal = checkErasureRequest({
    role,
    typed: String(formData.get('confirm') ?? ''),
    expected,
  })
  if (refusal === 'not-owner') {
    throw new Error(`only the workspace owner can delete a ${subject}`)
  }
  return refusal
    ? refuse(formData, `Nothing was deleted. Type ${expected} to confirm the deletion.`)
    : null
}

const refuseSecondErasure = (formData: FormData, subject: string): Refusal =>
  refuse(formData, `A deletion is already queued for this ${subject}.`)

export const requestProjectErasure = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  const refusal = refuseErasure(formData, {
    subject: 'project',
    role: project.role,
    expected: project.slug,
  })
  if (refusal) return refusal

  const { isAlreadyQueued } = await requestErasure(prisma, {
    target: {
      kind: 'project',
      id: project.id,
      orgId: project.orgId,
      artifactPrefix: projectArtifactPrefix(project.orgId, project.id),
    },
    subject: `project "${project.name}" (${project.slug})`,
    actor: user.email ?? user.id,
    actorUserId: user.id,
  })
  if (isAlreadyQueued) return refuseSecondErasure(formData, 'project')

  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId: user.id,
    action: 'project.erasure_requested',
    target: project.slug,
  })

  revalidatePath(`/projects/${projectId}/settings/data`)
  redirect(`/projects/${projectId}/settings/data?requested=project`)
}

export const requestWorkspaceErasure = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  const refusal = refuseErasure(formData, {
    subject: 'workspace',
    role: project.role,
    expected: project.orgSlug,
  })
  if (refusal) return refusal

  const { isAlreadyQueued } = await requestErasure(prisma, {
    target: {
      kind: 'org',
      id: project.orgId,
      orgId: project.orgId,
      artifactPrefix: orgArtifactPrefix(project.orgId),
    },
    subject: `workspace "${project.orgName}" (${project.orgSlug})`,
    actor: user.email ?? user.id,
    actorUserId: user.id,
  })
  if (isAlreadyQueued) return refuseSecondErasure(formData, 'workspace')

  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'workspace.erasure_requested',
    target: project.orgSlug,
  })

  redirect('/projects')
}
