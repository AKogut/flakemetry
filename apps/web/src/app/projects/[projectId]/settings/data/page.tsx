import type { RetentionWindow } from '@flakemetry/contracts'
import { getPrismaClient } from '@flakemetry/db'
import {
  canManage,
  findQueuedErasure,
  formatBytes,
  getEffectiveProjectPolicy,
  getProjectUsage,
  listDataRequests,
} from '@flakemetry/queries'
import { projectArtifactPrefix, resolveObjectStore } from '@flakemetry/storage'

import { ActionForm, FormInput } from '@/components/action-form'
import { AppLink } from '@/components/app-link'
import { requestProjectErasure, requestWorkspaceErasure } from '@/lib/actions/erasure'
import { formatWhen } from '@/lib/format'
import { retentionOf } from '@/lib/retention'
import { requireUser } from '@/lib/session'
import { requireProjectAccess } from '@/lib/tenant'

const prisma = getPrismaClient()

const capLabel = (used: number, cap: number, format: (value: number) => string) => {
  if (cap <= 0) return null
  return used > cap ? (
    <strong> — over the cap of {format(cap)}; the next retention sweep trims the oldest</strong>
  ) : (
    <> (cap {format(cap)})</>
  )
}

const retentionLabel = ({ days, source }: RetentionWindow): string =>
  days === null ? 'kept forever' : `${days} days${source === 'env' ? ' (server default)' : ''}`

export default async function DataPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>
  searchParams: Promise<{ requested?: string }>
}) {
  const { projectId } = await params
  const { requested } = await searchParams
  const user = await requireUser()
  const project = await requireProjectAccess(user.id, projectId)

  const effective = await getEffectiveProjectPolicy(prisma, projectId)
  const store = resolveObjectStore(process.env)
  const usage = await getProjectUsage(
    prisma,
    projectId,
    effective.effective.aiDailyTokenBudget.value,
    {
      artifacts: store ? { prefix: projectArtifactPrefix(project.orgId, project.id), store } : null,
    },
  )

  const requests = await listDataRequests(prisma, { projectId })
  const retention = retentionOf(effective.stored)

  const executionCap = effective.effective.storageMaxExecutions.value
  const artifactCapMb = effective.effective.storageMaxArtifactMb.value

  const isOwner = project.role === 'owner'
  const showReason = canManage(project.role)
  const queuedErasure = await findQueuedErasure(prisma, {
    kind: 'project',
    id: project.id,
    orgId: project.orgId,
  })

  return (
    <>
      <h1 className="page-title">Data</h1>
      <p className="page-subtitle">
        Export everything this project holds, see how long it is kept, and delete it for good.
      </p>

      {requested === 'project' && queuedErasure ? (
        <div className="card" style={{ marginBottom: '1.25rem', borderColor: 'var(--accent)' }}>
          <strong>Deletion requested.</strong> The ingest tokens for this project are revoked
          already, so nothing new can arrive. The worker erases the rest within a minute and records
          the result below.
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <h2 style={{ marginTop: 0 }}>Export</h2>
        <p className="muted">
          A gzipped NDJSON archive: a manifest line, one line per row, an inventory of the stored
          artifacts and a closing summary that says how much the file should contain. Ingest token
          hashes, and the addresses and signing secrets of notification channels, are left out. The
          audit log is in it for owners and admins.
        </p>
        <a className="btn" href={`/projects/${projectId}/settings/data/export`}>
          Download export
        </a>
        <p className="muted" style={{ fontSize: '0.85rem', marginBottom: 0 }}>
          The same archive is available to automation at{' '}
          <span className="mono">GET /v1/export</span> with a token carrying the{' '}
          <span className="mono">read</span> scope, without the audit log.
        </p>
      </div>

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <h2 style={{ marginTop: 0 }}>What this project is using</h2>
        <table>
          <tbody>
            <tr>
              <td>AI tokens today</td>
              <td className="muted">
                {usage.ai.analysisOff
                  ? `${usage.ai.spentToday.toLocaleString()} — root-cause analysis is off, the daily budget is 0`
                  : `${usage.ai.spentToday.toLocaleString()} of ${usage.ai.budget.toLocaleString()}`}
                {usage.ai.exhausted ? (
                  <strong> — budget spent, root-cause analysis is paused until tomorrow</strong>
                ) : null}
              </td>
            </tr>
            <tr>
              <td>Root-cause reports today</td>
              <td className="muted">{usage.ai.reportsToday}</td>
            </tr>
            <tr>
              <td>Raw executions (hot)</td>
              <td className="muted">
                {usage.rows.executions.toLocaleString()} across {usage.rows.runs.toLocaleString()}{' '}
                runs and {usage.rows.identities.toLocaleString()} tests
                {capLabel(usage.rows.executions, executionCap, (n) => n.toLocaleString())}
              </td>
            </tr>
            <tr>
              <td>Daily rollups (cold)</td>
              <td className="muted">
                {usage.rows.rollups.toLocaleString()} rows, kept when raw executions are pruned
              </td>
            </tr>
            <tr>
              <td>Artifacts</td>
              <td className="muted">
                {usage.artifacts
                  ? `${usage.artifacts.objects.toLocaleString()} objects, ${formatBytes(usage.artifacts.bytes)}`
                  : store
                    ? 'object storage did not answer the dashboard'
                    : 'object storage is not configured'}
                {usage.artifacts
                  ? capLabel(usage.artifacts.bytes, artifactCapMb * 1024 * 1024, formatBytes)
                  : null}
              </td>
            </tr>
            <tr>
              <td>Oldest execution (UTC)</td>
              <td className="muted">
                {usage.oldestExecution ? formatWhen(usage.oldestExecution) : '—'}
              </td>
            </tr>
          </tbody>
        </table>
        <p className="muted" style={{ fontSize: '0.85rem', marginBottom: 0 }}>
          The token budget stops root-cause analysis for the day when it runs out, or when the next
          request needs more than what is left. Without this line a project that quietly stopped
          analysing looks exactly like one that had nothing to analyse.
        </p>
      </div>

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <h2 style={{ marginTop: 0 }}>Retention</h2>
        <table>
          <tbody>
            <tr>
              <td>Executions</td>
              <td className="muted">{retentionLabel(retention.executions)}</td>
            </tr>
            <tr>
              <td>Artifacts</td>
              <td className="muted">
                {retentionLabel(retention.artifacts)}
                {retention.artifacts.heldByExecutions ? ', as long as the executions' : ''}
              </td>
            </tr>
          </tbody>
        </table>
        <p className="muted" style={{ fontSize: '0.85rem', marginBottom: 0 }}>
          Set these per project on the{' '}
          <AppLink href={`/projects/${projectId}/settings/policy`}>Policy</AppLink> page. Rolled-up
          daily statistics outlive the raw executions they were computed from.
        </p>
      </div>

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <h2 style={{ marginTop: 0 }}>Export and deletion history</h2>
        {requests.length === 0 ? (
          <div className="empty">Nothing yet.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When (UTC)</th>
                <th>What</th>
                <th>Who</th>
                <th>Status</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((request) => (
                <tr key={request.id}>
                  <td className="muted nowrap">{formatWhen(request.createdAt)}</td>
                  <td>{request.kind}</td>
                  <td className="muted name">{request.actor}</td>
                  <td>{request.status}</td>
                  <td className="muted name">
                    {request.status === 'failed'
                      ? ((showReason ? request.error : null) ?? 'failed')
                      : `${request.rowCount ?? 0} rows, ${request.artifactCount ?? 0} artifacts`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card" style={{ borderColor: 'var(--danger, #b91c1c)' }}>
        <h2 style={{ marginTop: 0 }}>Delete</h2>
        {queuedErasure ? (
          <div className="error-box">
            A deletion is already queued for this{' '}
            {queuedErasure.kind === 'org' ? 'workspace' : 'project'}.
          </div>
        ) : null}

        {isOwner && queuedErasure?.kind !== 'org' ? (
          <>
            {queuedErasure ? null : (
              <>
                <p className="muted">
                  Deleting removes every run, execution, score and stored artifact. It cannot be
                  undone, and the export above is the only copy you will have.
                </p>

                <ActionForm
                  action={requestProjectErasure}
                  style={{ display: 'flex', gap: '0.75rem' }}
                >
                  <input type="hidden" name="projectId" value={projectId} />
                  <FormInput name="confirm" placeholder={`Type ${project.slug} to confirm`} />
                  <button className="btn btn-danger" type="submit" style={{ whiteSpace: 'nowrap' }}>
                    Delete this project
                  </button>
                </ActionForm>
              </>
            )}

            <p className="muted" style={{ marginTop: '1.5rem' }}>
              Deleting the workspace <strong>{project.orgName}</strong> removes every project in it,
              along with its members&apos; access.
            </p>

            <ActionForm
              action={requestWorkspaceErasure}
              style={{ display: 'flex', gap: '0.75rem' }}
            >
              <input type="hidden" name="projectId" value={projectId} />
              <FormInput name="confirm" placeholder={`Type ${project.orgSlug} to confirm`} />
              <button className="btn btn-danger" type="submit" style={{ whiteSpace: 'nowrap' }}>
                Delete the whole workspace
              </button>
            </ActionForm>
          </>
        ) : null}
        {isOwner ? null : (
          <p className="muted" style={{ marginBottom: 0 }}>
            Only the workspace owner can delete a project.
          </p>
        )}
      </div>
    </>
  )
}
