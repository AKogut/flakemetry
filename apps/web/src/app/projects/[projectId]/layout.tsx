import { getPrismaClient } from '@flakemetry/db'
import { canManage, hasTestCaseComparison } from '@flakemetry/queries'
import type { ReactNode } from 'react'

import { Brand } from '@/components/brand'
import { ProjectNav, type ProjectSection } from '@/components/project-nav'
import { QuickSearch } from '@/components/quick-search'
import { SignInLink } from '@/components/sign-in-link'
import { SignOutButton } from '@/components/sign-out-button'
import { ThemeSwitch } from '@/components/theme-switch'
import { sectionPath } from '@/lib/open-section'
import { storedTheme } from '@/lib/stored-theme'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const READ_SECTIONS: ProjectSection[] = [
  { path: '', label: 'Overview' },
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
  const [showTestCases, theme] = await Promise.all([
    hasTestCaseComparison(prisma, projectId),
    storedTheme(),
  ])
  const base = `/projects/${projectId}`
  const sections = READ_SECTIONS.filter(({ path }) => path !== 'test-cases' || showTestCases)
  const settings = [
    ...(isMember ? MEMBER_SETTINGS : []),
    ...(isMember && canManage(project.orgRole)
      ? [{ path: 'settings/audit', label: 'Audit log' }]
      : []),
  ]

  return (
    <div className="shell">
      <a className="skip-link" href="#content">
        Skip to the page
      </a>
      <aside className="sidebar">
        <Brand />

        <div className="sidebar-project">
          <div className="sidebar-org">{project.orgName}</div>
          <div className="sidebar-name">{project.name}</div>
        </div>

        <QuickSearch
          project={base}
          pages={[...sections, ...settings].map(({ path, label }) => ({
            label,
            href: sectionPath(base, path),
          }))}
        />

        <ProjectNav
          project={base}
          sections={sections}
          settings={settings}
          linksToProjects={isMember}
        />

        {user ? (
          <div className="user">
            <div>{user.name ?? user.email}</div>
            <ThemeSwitch stored={theme} />
            <SignOutButton />
          </div>
        ) : (
          <div className="user">
            <div>Public project, read only</div>
            <ThemeSwitch stored={theme} />
            <SignInLink />
          </div>
        )}
      </aside>

      <main className="main" id="content" tabIndex={-1}>
        {children}
      </main>
    </div>
  )
}
