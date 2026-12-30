import { redirect } from 'next/navigation'

import { ActionForm, FormInput } from '@/components/action-form'
import { AppLink } from '@/components/app-link'
import { TopBar } from '@/components/top-bar'
import { createProject } from '@/lib/actions/projects'
import { requireUser } from '@/lib/session'
import { listAccessibleWorkspaces } from '@/lib/tenant'

const canManage = (role: string): boolean => role === 'owner' || role === 'admin'

export default async function ProjectsPage() {
  const user = await requireUser()
  const workspaces = await listAccessibleWorkspaces(user.id)
  if (workspaces.length === 0) redirect('/onboarding')

  return (
    <main className="container">
      <TopBar />
      <div className="row-between">
        <h1 className="page-title">Projects</h1>
        {workspaces.some((workspace) => canManage(workspace.role)) ? (
          <AppLink className="mono muted" style={{ fontSize: '0.85rem' }} href="/usage">
            usage and limits
          </AppLink>
        ) : null}
      </div>
      <p className="page-subtitle">
        Each project keeps its own history, policy and ingest tokens. Add one per repository or
        suite you want tracked separately.
      </p>

      {workspaces.map((workspace) => (
        <div className="card" key={workspace.id} style={{ marginBottom: '1.25rem' }}>
          <div className="row-between" style={{ marginBottom: '0.6rem' }}>
            <strong>{workspace.name}</strong>
            <span className="muted" style={{ fontSize: '0.8rem' }}>
              {workspace.projects.length} project{workspace.projects.length === 1 ? '' : 's'}
            </span>
          </div>

          {workspace.projects.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              {canManage(workspace.role)
                ? 'There is no project here. Add one to collect test runs. Its settings are also where you manage this workspace and its members.'
                : 'There is no project here that you can open. Ask an owner or an admin of this workspace for access.'}
            </p>
          ) : null}

          <ul className="reasons reasons-of-names">
            {workspace.projects.map((project) => (
              <li key={project.id}>
                <AppLink href={`/projects/${project.id}/runs`}>{project.name}</AppLink>
                <span className="mono muted" style={{ fontSize: '0.8rem' }}>
                  {' '}
                  · {project.slug}
                </span>
                <span style={{ marginLeft: 'auto' }}>
                  <AppLink
                    className="mono muted"
                    style={{ fontSize: '0.8rem' }}
                    href={`/projects/${project.id}/settings/tokens`}
                  >
                    tokens
                  </AppLink>
                </span>
              </li>
            ))}
          </ul>

          {canManage(workspace.role) ? (
            <ActionForm
              action={createProject}
              className="row-between"
              style={{ gap: '0.5rem', marginTop: '0.8rem' }}
            >
              <input type="hidden" name="orgId" value={workspace.id} />
              <FormInput
                className="input"
                name="projectName"
                placeholder="New project name"
                required
                style={{ flex: 1 }}
              />
              <button className="btn" type="submit">
                Add project
              </button>
            </ActionForm>
          ) : null}
        </div>
      ))}
    </main>
  )
}
