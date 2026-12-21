import { getPrismaClient } from '@flakemetry/db'
import { canManage } from '@flakemetry/queries'

import { NewTokenForm } from '@/components/new-token-form'
import { revokeIngestToken } from '@/lib/actions/tokens'
import { requireUser } from '@/lib/session'
import { requireProjectAccess } from '@/lib/tenant'
import { shownScopes } from '@/lib/token-scopes'

const prisma = getPrismaClient()

const formatDate = (date: Date | null): string =>
  date
    ? new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(
        date,
      )
    : '—'

export default async function TokensPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await requireUser()
  const project = await requireProjectAccess(user.id, projectId)
  const canEdit = canManage(project.role)

  const tokens = await prisma.ingestToken.findMany({
    where: { projectId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      name: true,
      scopes: true,
      lastUsedAt: true,
      revokedAt: true,
      createdAt: true,
    },
  })

  return (
    <>
      <h1 className="page-title">Ingest tokens</h1>
      <p className="page-subtitle">
        A token lets a CI job or a script work with this project, and with no other. Store it as{' '}
        <span className="mono">FLAKEMETRY_TOKEN</span> in your CI secrets.
      </p>

      {canEdit ? (
        <NewTokenForm projectId={projectId} />
      ) : (
        <div className="notice-box" style={{ borderLeftColor: 'var(--muted)' }}>
          You have read-only access. Only owners and admins can create and revoke tokens.
        </div>
      )}

      <div className="card">
        {tokens.length === 0 ? (
          <div className="empty">No tokens yet.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>May</th>
                <th>Created</th>
                <th>Last used</th>
                <th>Status</th>
                {canEdit ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {tokens.map((token) => (
                <tr key={token.id}>
                  <td className="name">{token.name}</td>
                  <td className="muted">{shownScopes(token.scopes)}</td>
                  <td className="muted nowrap">{formatDate(token.createdAt)}</td>
                  <td className="muted nowrap">{formatDate(token.lastUsedAt)}</td>
                  <td>
                    {token.revokedAt ? (
                      <span className="muted">revoked</span>
                    ) : (
                      <span className="status">
                        <span className="dot dot-passed" />
                        active
                      </span>
                    )}
                  </td>
                  {canEdit ? (
                    <td style={{ textAlign: 'right' }}>
                      {token.revokedAt ? null : (
                        <form action={revokeIngestToken}>
                          <input type="hidden" name="projectId" value={projectId} />
                          <input type="hidden" name="tokenId" value={token.id} />
                          <button className="btn btn-danger" type="submit">
                            Revoke
                          </button>
                        </form>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}
