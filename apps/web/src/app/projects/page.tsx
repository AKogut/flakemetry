import { ActionForm, FormInput } from '@/components/action-form'
import { AppLink } from '@/components/app-link'
import { TopBar } from '@/components/top-bar'
import { createProject } from '@/lib/actions/projects'
import { requireUser } from '@/lib/session'
import { listAccessibleProjects } from '@/lib/tenant'

const canManage = (role: string): boolean => role === 'owner' || role === 'admin'

export default async function ProjectsPage() {
  const user = await requireUser()
  const projects = await listAccessibleProjects(user.id)

  const workspaces = new Map<string, { name: string; role: string; projects: typeof projects }>()
  for (const project of projects) {
    const existing = workspaces.get(project.orgId)
    if (existing) existing.projects.push(project)
    else
      workspaces.set(project.orgId, {
        name: project.orgName,
        role: project.orgRole,
        projects: [project],
      })
  }

  return (
    <main className="container">
      <TopBar />
      <div className="row-between">
        <h1 className="page-title">Projects</h1>
        {[...workspaces.values()].some((workspace) => canManage(workspace.role)) ? (
          <AppLink className="mono muted" style={{ fontSize: '0.85rem' }} href="/usage">
            usage and limits
          </AppLink>
        ) : null}
      </div>
      <p className="page-subtitle">
        Each project keeps its own history, policy and ingest tokens. Add one per repository or
        suite you want tracked separately.
      </p>

      {[...workspaces.entries()].map(([orgId, workspace]) => (
        <div className="card" key={orgId} style={{ marginBottom: '1.25rem' }}>
          <div className="row-between" style={{ marginBottom: '0.6rem' }}>
            <strong>{workspace.name}</strong>
            <span className="muted" style={{ fontSize: '0.8rem' }}>
              {workspace.projects.length} project{workspace.projects.length === 1 ? '' : 's'}
            </span>
          </div>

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
              <input type="hidden" name="orgId" value={orgId} />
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
