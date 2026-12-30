import { getPrismaClient } from '@flakemetry/db'
import { effectiveProjectRole } from '@flakemetry/queries'
import { redirect } from 'next/navigation'

import { isId } from './ids'

const prisma = getPrismaClient()

const grantsReaching = (userId: string) => ({
  where: { OR: [{ userId }, { team: { members: { some: { userId } } } }] },
  select: { role: true },
})

export interface AccessibleProject {
  id: string
  name: string
  slug: string
  orgId: string
  orgName: string
  orgSlug: string
  role: string
  orgRole: string
  restricted: boolean
  public: boolean
}

export interface ProjectViewer {
  project: AccessibleProject
  isMember: boolean
}

export interface AccessibleWorkspace {
  id: string
  name: string
  role: string
  projects: AccessibleProject[]
}

export const listAccessibleWorkspaces = async (userId: string): Promise<AccessibleWorkspace[]> => {
  const memberships = await prisma.membership.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: {
      role: true,
      org: {
        select: {
          id: true,
          name: true,
          slug: true,
          projects: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              name: true,
              slug: true,
              restricted: true,
              public: true,
              grants: grantsReaching(userId),
            },
          },
        },
      },
    },
  })

  return memberships.map((membership) => ({
    id: membership.org.id,
    name: membership.org.name,
    role: membership.role,
    projects: membership.org.projects.flatMap((project) => {
      const role = effectiveProjectRole({
        orgRole: membership.role,
        restricted: project.restricted,
        grantRoles: project.grants.map((grant) => grant.role),
      })
      if (!role) return []
      return [
        {
          id: project.id,
          name: project.name,
          slug: project.slug,
          orgId: membership.org.id,
          orgName: membership.org.name,
          orgSlug: membership.org.slug,
          role,
          orgRole: membership.role,
          restricted: project.restricted,
          public: project.public,
        },
      ]
    }),
  }))
}

export const listAccessibleProjects = async (userId: string): Promise<AccessibleProject[]> =>
  (await listAccessibleWorkspaces(userId)).flatMap((workspace) => workspace.projects)

export const findProjectAccess = async (
  userId: string,
  projectId: string,
): Promise<AccessibleProject | null> => {
  if (!isId(projectId)) return null
  const project = await prisma.project.findFirst({
    where: { id: projectId, org: { memberships: { some: { userId } } } },
    select: {
      id: true,
      name: true,
      slug: true,
      restricted: true,
      public: true,
      grants: grantsReaching(userId),
      org: {
        select: {
          id: true,
          name: true,
          slug: true,
          memberships: { where: { userId }, select: { role: true }, take: 1 },
        },
      },
    },
  })
  if (!project) return null

  const orgRole = project.org.memberships[0]?.role
  if (!orgRole) return null
  const role = effectiveProjectRole({
    orgRole,
    restricted: project.restricted,
    grantRoles: project.grants.map((grant) => grant.role),
  })
  if (!role) return null

  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    orgId: project.org.id,
    orgName: project.org.name,
    orgSlug: project.org.slug,
    role,
    orgRole,
    restricted: project.restricted,
    public: project.public,
  }
}

export const findPublicProject = async (projectId: string): Promise<AccessibleProject | null> => {
  if (!isId(projectId)) return null
  const project = await prisma.project.findFirst({
    where: { id: projectId, public: true, restricted: false },
    select: {
      id: true,
      name: true,
      slug: true,
      org: { select: { id: true, name: true, slug: true } },
    },
  })
  if (!project) return null

  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    orgId: project.org.id,
    orgName: project.org.name,
    orgSlug: project.org.slug,
    role: 'viewer',
    orgRole: 'viewer',
    restricted: false,
    public: true,
  }
}

export const resolveProjectViewer = async (
  userId: string | null,
  projectId: string,
): Promise<ProjectViewer | null> => {
  const membership = userId ? await findProjectAccess(userId, projectId) : null
  if (membership) return { project: membership, isMember: true }
  const project = await findPublicProject(projectId)
  return project ? { project, isMember: false } : null
}

export const requireProjectAccess = async (
  userId: string,
  projectId: string,
): Promise<AccessibleProject> => {
  const project = await findProjectAccess(userId, projectId)
  if (!project) redirect('/')
  return project
}

export const resolveActiveProject = async (
  userId: string,
  requestedProjectId?: string,
): Promise<AccessibleProject | null> => {
  if (requestedProjectId) return requireProjectAccess(userId, requestedProjectId)
  const projects = await listAccessibleProjects(userId)
  return projects[0] ?? null
}
