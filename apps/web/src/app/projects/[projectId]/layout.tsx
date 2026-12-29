import { getPrismaClient } from '@flakemetry/db'
import { canManage, hasTestCaseComparison } from '@flakemetry/queries'
import type { ReactNode } from 'react'

import { ProjectNav, type ProjectSection } from '@/components/project-nav'
import { SignInLink } from '@/components/sign-in-link'
import { SignOutButton } from '@/components/sign-out-button'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const READ_SECTIONS: ProjectSection[] = [
  { path: 'runs', label: 'Runs' },
  { path: 'flaky', label: 'Flaky board' },
  { path: 'suite-health', label: 'Suite health' },
  { path: 'health', label: 'Test health' },
  { path: 'test-cases', label: 'Test cases' },
  { path: 'cost', label: 'Cost' },
]

const MEMBER_SETTINGS: ProjectSection[] = [
  { path: 'settings/policy', label: 'Policy' },
  { path: 'settings/tokens', label: 'Ingest tokens' },
  { path: 'settings/notifications', label: 'Notifications' },
  { path: 'settings/badges', label: 'Badges' },
  { path: 'settings/members', label: 'Members' },
  { path: 'settings/teams', label: 'Teams' },
  { path: 'settings/data', label: 'Data' },
]

export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ projectId: string }>
}) {
  const { projectId } = await params
  const { project, user, isMember } = await requireProjectViewer(projectId)
  const showTestCases = await hasTestCaseComparison(prisma, projectId)
  const sections = READ_SECTIONS.filter(({ path }) => path !== 'test-cases' || showTestCases)
  const settings = [
    ...(isMember ? MEMBER_SETTINGS : []),
    ...(isMember && canManage(project.orgRole)
      ? [{ path: 'settings/audit', label: 'Audit log' }]
      : []),
  ]

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          flake<span>metry</span>
        </div>

        <div className="sidebar-project">
          <div className="muted" style={{ fontSize: '0.75rem', textTransform: 'uppercase' }}>
            {project.orgName}
          </div>
          <div style={{ fontWeight: 600 }}>{project.name}</div>
        </div>

        <ProjectNav
          project={`/projects/${projectId}`}
          sections={sections}
          settings={settings}
          linksToProjects={isMember}
        />

        {user ? (
          <div className="user">
            <div>{user.name ?? user.email}</div>
            <SignOutButton />
          </div>
        ) : (
          <div className="user">
            <div className="muted">Public project, read only</div>
            <SignInLink />
          </div>
        )}
      </aside>

      <main className="main">{children}</main>
    </div>
  )
}
