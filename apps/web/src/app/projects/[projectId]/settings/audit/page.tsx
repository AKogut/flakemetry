import { idSchema } from '@flakemetry/contracts'
import { getPrismaClient } from '@flakemetry/db'
import { canManage, listAuditEvents } from '@flakemetry/queries'
import { redirect } from 'next/navigation'

import { formatWhenExactly } from '@/lib/format'
import { requireUser } from '@/lib/session'
import { requireProjectAccess } from '@/lib/tenant'

const prisma = getPrismaClient()

const EVENTS_PER_PAGE = 100

const describeDetails = (details: unknown, alreadyShown: string | null): string => {
  if (!details || typeof details !== 'object') return ''
  return Object.entries(details as Record<string, unknown>)
    .filter(([key, value]) => value !== null && value !== alreadyShown && key !== 'teamId')
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
    .join(' · ')
}

export default async function AuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>
  searchParams: Promise<{ cursor?: string }>
}) {
  const { projectId } = await params
  const cursor = idSchema.safeParse((await searchParams).cursor).data
  const user = await requireUser()
  const project = await requireProjectAccess(user.id, projectId)
  if (!canManage(project.orgRole)) redirect(`/projects/${projectId}/runs`)

  const [{ items: events, nextCursor }, projects] = await Promise.all([
    listAuditEvents(prisma, project.orgId, {
      limit: EVENTS_PER_PAGE,
      ...(cursor ? { cursor } : {}),
    }),
    prisma.project.findMany({ where: { orgId: project.orgId }, select: { id: true, name: true } }),
  ])
  const projectNames = new Map(projects.map((entry) => [entry.id, entry.name]))

  return (
    <>
      <h1 className="page-title">Audit log</h1>
      <p className="page-subtitle">
        Every change to access, tokens, policy, notifications, quarantine and data in the{' '}
        <strong>{project.orgName}</strong> workspace, newest first. Only owners and admins can read
        it, and entries outlive the projects and people they mention.
      </p>

      <div className="card">
        {events.length === 0 ? (
          <div className="empty">Nothing recorded yet.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When (UTC)</th>
                <th>Who</th>
                <th>What</th>
                <th>Project</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id}>
                  <td className="muted nowrap">{formatWhenExactly(event.createdAt)}</td>
                  <td className="name">
                    {event.actorName ?? (event.actorId ? 'former member' : 'system')}
                  </td>
                  <td className="mono name">
                    {event.action}
                    {event.target ? (
                      <span className="muted" title={event.target}>
                        {' '}
                        {event.targetName ?? event.target}
                      </span>
                    ) : null}
                  </td>
                  <td className="muted name">
                    {event.projectId
                      ? (projectNames.get(event.projectId) ?? 'deleted project')
                      : '—'}
                  </td>
                  <td className="muted name" style={{ fontSize: '0.8rem' }}>
                    {describeDetails(event.details, event.targetName ?? event.target)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {nextCursor ? (
        <div className="pager">
          <a className="btn btn-secondary" href={`?cursor=${nextCursor}`}>
            Older entries
          </a>
        </div>
      ) : null}
    </>
  )
}
