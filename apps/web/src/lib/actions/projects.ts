'use server'

import { getPrismaClient } from '@flakemetry/db'
import { canManage, recordAudit } from '@flakemetry/queries'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { type FormState, refuse } from '../form-state'
import { requireUser } from '../session'

const prisma = getPrismaClient()

const slugify = (value: string): string =>
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)

const TOO_MANY_ALIKE = 'Too many names here look like this one. Choose another name.'

const uniqueOrgSlug = async (base: string): Promise<string | null> => {
  const seed = base || 'workspace'
  for (let suffix = 0; suffix < 50; suffix += 1) {
    const candidate = suffix === 0 ? seed : `${seed}-${suffix}`
    const taken = await prisma.org.findUnique({ where: { slug: candidate }, select: { id: true } })
    if (!taken) return candidate
  }
  return null
}

/** Slugs are unique per workspace, so a second project named like one in another
 * workspace is fine — but two "Web" projects side by side would collide, and Prisma
 * would surface that as a raw constraint error rather than anything a user can act on. */
const uniqueProjectSlug = async (orgId: string, base: string): Promise<string | null> => {
  const seed = base || 'project'
  for (let suffix = 0; suffix < 50; suffix += 1) {
    const candidate = suffix === 0 ? seed : `${seed}-${suffix}`
    const taken = await prisma.project.findFirst({
      where: { orgId, slug: candidate },
      select: { id: true },
    })
    if (!taken) return candidate
  }
  return null
}

export const createProject = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const orgId = String(formData.get('orgId') ?? '')
  const name = String(formData.get('projectName') ?? '').trim()
  if (!name) return refuse(formData, 'A project needs a name.')

  const membership = await prisma.membership.findFirst({
    where: { userId: user.id, orgId },
    select: { role: true },
  })
  if (!membership || !canManage(membership.role))
    throw new Error('only owners and admins can add a project')

  const slug = await uniqueProjectSlug(orgId, slugify(name))
  if (!slug) return refuse(formData, TOO_MANY_ALIKE)
  const project = await prisma.project.create({
    data: { orgId, name, slug },
    select: { id: true },
  })
  await recordAudit(prisma, {
    orgId,
    projectId: project.id,
    actorId: user.id,
    action: 'project.created',
    target: name,
  })

  revalidatePath('/projects')
  redirect(`/projects/${project.id}/settings/tokens`)
}

export const createWorkspace = async (
  _previous: FormState,
  formData: FormData,
): Promise<FormState> => {
  const user = await requireUser()
  const orgName = String(formData.get('orgName') ?? '').trim()
  const projectName = String(formData.get('projectName') ?? '').trim()
  if (!orgName || !projectName) {
    return refuse(formData, 'A workspace and its first project both need a name.')
  }
  const slug = await uniqueOrgSlug(slugify(orgName))
  if (!slug) return refuse(formData, TOO_MANY_ALIKE)

  const project = await prisma.$transaction(async (tx) => {
    const org = await tx.org.create({
      data: {
        name: orgName,
        slug,
        memberships: { create: { userId: user.id, role: 'owner' } },
      },
      select: { id: true },
    })
    return tx.project.create({
      data: { orgId: org.id, name: projectName, slug: slugify(projectName) || 'default' },
      select: { id: true, orgId: true },
    })
  })
  await recordAudit(prisma, {
    orgId: project.orgId,
    projectId: project.id,
    actorId: user.id,
    action: 'workspace.created',
    target: orgName,
  })

  redirect(`/projects/${project.id}/settings/tokens`)
}
