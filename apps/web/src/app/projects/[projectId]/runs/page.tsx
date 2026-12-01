import { getPrismaClient } from '@flakemetry/db'
import { getIngestionHealth, type IncompleteTrace, listRuns } from '@flakemetry/queries'

import { ESTIMATED_DURATION_HINT, formatRunDuration, formatWhen, runStatusDot } from '@/lib/format'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const RUNS_PER_PAGE = 20

const count = (value: number, noun: string): string =>
  `${value.toLocaleString('en-US')} ${noun}${value === 1 ? '' : 's'}`

const describeTrace = (trace: IncompleteTrace): string => {
  const refused =
    trace.lateSpans > 0
      ? `, and ${count(trace.lateSpans, 'span')} sent after that were refused`
      : ''
  if (trace.state === 'expired') {
    return `its test.run span never arrived, so the ${count(trace.spans, 'span')} held for it were discarded${refused}`
  }
  if (trace.state === 'failed') {
    return `could not be assembled: ${trace.lastError ?? 'no reason recorded'}${refused}`
  }
  const missing: string[] = []
  if (trace.lateSpans > 0) {
    missing.push(`${count(trace.lateSpans, 'span')} that arrived after it was assembled`)
  }
  if (trace.excessSpans > 0) {
    missing.push(`${count(trace.excessSpans, 'span')} over the limit for one trace`)
  }
  if (trace.declaredSpans != null && trace.spans < trace.declaredSpans) {
    missing.push(
      `${count(trace.declaredSpans - trace.spans, 'span')} of the ${trace.declaredSpans.toLocaleString('en-US')} its run span declared`,
    )
  }
  return `stored without ${missing.join(', ')}`
}

export default async function RunsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>
  searchParams: Promise<{ cursor?: string; branch?: string }>
}) {
  const { projectId } = await params
  const { cursor, branch } = await searchParams
  await requireProjectViewer(projectId)

  const [{ items, nextCursor }, ingestion] = await Promise.all([
    listRuns(prisma, projectId, {
      limit: RUNS_PER_PAGE,
      ...(cursor ? { cursor } : {}),
      ...(branch ? { branch } : {}),
    }),
    getIngestionHealth(prisma, projectId),
  ])

  const base = `/projects/${projectId}/runs`
  const branchQuery = branch ? `&branch=${encodeURIComponent(branch)}` : ''

  return (
    <>
      <h1 className="page-title">Runs</h1>

      <p className="page-subtitle">
        {branch ? (
          <>
            Filtered to <span className="mono">{branch}</span> ·{' '}
            <a href={base} style={{ color: 'var(--accent)' }}>
              clear
            </a>
          </>
        ) : (
          'Every CI run ingested for this project, newest first.'
        )}
      </p>

      {ingestion.failed > 0 ? (
        <div className="error-box">
          <strong>
            {ingestion.failed} run{ingestion.failed === 1 ? '' : 's'} could not be processed
          </strong>
          <p style={{ fontSize: '0.85rem', margin: '0.35rem 0 0.5rem' }}>
            These were accepted by the API but failed every retry, so they are missing from the list
            below.
          </p>
          <ul style={{ fontSize: '0.8rem', margin: 0, paddingLeft: '1.1rem' }}>
            {ingestion.recent.map((job) => (
              <li key={job.id}>
                <span className="mono">{job.idempotencyKey}</span> —{' '}
                {job.lastError ?? 'no reason recorded'}{' '}
                <span className="muted">
                  ({job.attempts} attempt{job.attempts === 1 ? '' : 's'},{' '}
                  {formatWhen(job.updatedAt)})
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {ingestion.traces > 0 ? (
        <div className="error-box">
          <strong>{count(ingestion.traces, 'OpenTelemetry run')} did not arrive whole</strong>
          <p style={{ fontSize: '0.85rem', margin: '0.35rem 0 0.5rem' }}>
            The API accepted their spans and held them for their run. These runs are missing from
            the list below, or are in it without some of their spans.
          </p>
          <ul style={{ fontSize: '0.8rem', margin: 0, paddingLeft: '1.1rem' }}>
            {ingestion.recentTraces.map((trace) => (
              <li key={trace.id}>
                <span className="mono">{trace.idempotencyKey ?? `trace ${trace.traceId}`}</span> —{' '}
                {describeTrace(trace)}
                {trace.settledAt ? (
                  <span className="muted"> ({formatWhen(trace.settledAt)})</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="card">
        {items.length === 0 ? (
          <div className="empty">
            <p>No runs yet.</p>
            <p style={{ fontSize: '0.85rem' }}>
              Add the reporter to your Playwright config and set{' '}
              <span className="mono">FLAKEMETRY_TOKEN</span> in CI to start ingesting.
            </p>
          </div>
        ) : (
          <table className="table-stack">
            <thead>
              <tr>
                <th>Status</th>
                <th>Commit</th>
                <th>Branch</th>
                <th>Tests</th>
                <th>Duration</th>
                <th>Started (UTC)</th>
              </tr>
            </thead>
            <tbody>
              {items.map((run) => (
                <tr key={run.id}>
                  <td>
                    <span className="status">
                      <span className={`dot ${runStatusDot(run.status)}`} />
                      {run.status}
                    </span>
                  </td>
                  <td className="mono">
                    <a href={`${base}/${run.id}`} className="run-link">
                      {run.commitSha.slice(0, 7)}
                    </a>
                    {run.variant ? (
                      <span className="pill" style={{ marginLeft: '0.4rem' }}>
                        {run.variant}
                      </span>
                    ) : null}
                  </td>
                  <td className="stack-main">
                    <a href={`${base}?branch=${encodeURIComponent(run.branch)}`} className="mono">
                      {run.branch}
                    </a>
                    {run.prNumber ? <span className="muted"> #{run.prNumber}</span> : null}
                  </td>
                  <td data-label="Tests">
                    {run.counts.total === 0 && run.status === 'failed' ? (
                      <span className="muted">no tests ran</span>
                    ) : (
                      <span className="counts">
                        <span className="count-pass">{run.counts.passed}</span>
                        <span className="count-fail">{run.counts.failed}</span>
                        <span className="count-flaky">{run.counts.flaky}</span>
                        <span className="count-skip">{run.counts.skipped}</span>
                      </span>
                    )}
                  </td>
                  <td className="muted" data-label="Duration">
                    {run.durationEstimated ? (
                      <span title={ESTIMATED_DURATION_HINT}>
                        ~{formatRunDuration(run.durationMs)}
                      </span>
                    ) : (
                      formatRunDuration(run.durationMs)
                    )}
                  </td>
                  <td className="muted">{formatWhen(run.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {nextCursor ? (
        <div className="pager">
          <a className="btn btn-secondary" href={`${base}?cursor=${nextCursor}${branchQuery}`}>
            Next page
          </a>
        </div>
      ) : null}
    </>
  )
}
