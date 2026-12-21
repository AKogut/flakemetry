'use server'

import { TOKEN_SCOPES } from '@flakemetry/contracts'
import { generateToken, getPrismaClient, hashToken } from '@flakemetry/db'
import { canManage, recordAudit } from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'

import { type Refusal, refuse } from '../form-state'
import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'

const prisma = getPrismaClient()

export interface NewToken {
  token: string | null
  refusal: Refusal | null
}

export const createIngestToken = async (
  previous: NewToken,
  formData: FormData,
): Promise<NewToken> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const name = String(formData.get('name') ?? '').trim() || 'ci'
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage ingest tokens')

  const requested = formData.getAll('scopes').map(String)
  const scopes = TOKEN_SCOPES.filter((scope) => requested.includes(scope))
  if (scopes.length === 0) {
    return {
      token: previous.token,
      refusal: refuse(formData, 'Choose at least one thing the token may do.'),
    }
  }

  const raw = generateToken()
  const token = await prisma.ingestToken.create({
    data: {
      orgId: project.orgId,
      projectId: project.id,
      name,
      tokenHash: hashToken(raw),
      scopes,
    },
    select: { id: true, scopes: true },
  })
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId: user.id,
    action: 'token.created',
    target: token.id,
    details: { name, scopes: token.scopes },
  })

  revalidatePath(`/projects/${projectId}/settings/tokens`)
  return { token: raw, refusal: null }
}

export const revokeIngestToken = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const tokenId = String(formData.get('tokenId') ?? '')
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage ingest tokens')

  const { count } = await prisma.ingestToken.updateMany({
    where: { id: tokenId, projectId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  if (count > 0) {
    await recordAudit(prisma, {
      orgId: project.orgId,
      projectId,
      actorId: user.id,
      action: 'token.revoked',
      target: tokenId,
    })
  }

  revalidatePath(`/projects/${projectId}/settings/tokens`)
}
