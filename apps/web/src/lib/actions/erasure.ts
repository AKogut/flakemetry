'use server'

import { getPrismaClient } from '@flakemetry/db'
import { recordAudit, requestErasure } from '@flakemetry/queries'
import { orgArtifactPrefix, projectArtifactPrefix } from '@flakemetry/storage'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { checkErasureRequest, type ErasureRefusal } from '../erasure-guard'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

const refuseErasure = (refusal: ErasureRefusal | null, subject: string, expected: string): void => {
  if (refusal === 'not-owner') {
    throw new Error(`only the workspace owner can delete a ${subject}`)
  }
  if (refusal === 'confirmation-mismatch') {
    throw new Error(`type ${expected} to confirm the deletion`)
  }
}

export const requestProjectErasure = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  refuseErasure(
    checkErasureRequest({
      role: project.role,
      typed: String(formData.get('confirm') ?? ''),
      expected: project.slug,
    }),
    'project',
    project.slug,
  )

  await requestErasure(prisma, {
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

export const requestWorkspaceErasure = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)

  refuseErasure(
    checkErasureRequest({
      role: project.role,
      typed: String(formData.get('confirm') ?? ''),
      expected: project.orgSlug,
    }),
    'workspace',
    project.orgSlug,
  )

  await requestErasure(prisma, {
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
  await recordAudit(prisma, {
    orgId: project.orgId,
    actorId: user.id,
    action: 'workspace.erasure_requested',
    target: project.orgSlug,
  })

  redirect('/projects')
}
