'use server'

import { TOKEN_SCOPES } from '@flakemetry/contracts'
import { generateToken, getPrismaClient, hashToken } from '@flakemetry/db'
import { canManage, recordAudit } from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'

import { requireUser } from '../session'
import { requireProjectAccess } from '../tenant'
import { NEW_TOKEN_COOKIE } from '../token-cookie'

const prisma = getPrismaClient()

export const createIngestToken = async (formData: FormData): Promise<void> => {
  const user = await requireUser()
  const projectId = String(formData.get('projectId') ?? '')
  const name = String(formData.get('name') ?? '').trim() || 'ci'
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.role)) throw new Error('only owners and admins can manage ingest tokens')

  // Default to ingest alone. A token created without a deliberate choice should be able to
  // do the one thing tokens have always done, not everything the API offers.
  const requested = formData.getAll('scopes').map(String)
  const scopes = TOKEN_SCOPES.filter((scope) => requested.includes(scope))

  const raw = generateToken()
  const token = await prisma.ingestToken.create({
    data: {
      orgId: project.orgId,
      projectId: project.id,
      name,
      tokenHash: hashToken(raw),
      scopes: scopes.length > 0 ? scopes : ['ingest'],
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

  const store = await cookies()
  store.set(NEW_TOKEN_COOKIE, raw, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: `/projects/${projectId}/settings/tokens`,
    maxAge: 120,
  })

  revalidatePath(`/projects/${projectId}/settings/tokens`)
  redirect(`/projects/${projectId}/settings/tokens?created=1`)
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
