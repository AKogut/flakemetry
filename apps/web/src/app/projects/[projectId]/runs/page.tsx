import { runsListInputSchema } from '@flakemetry/contracts'
import { getPrismaClient } from '@flakemetry/db'
import { canManage, getIngestionHealth, type IncompleteTrace, listRuns } from '@flakemetry/queries'

import { AppLink } from '@/components/app-link'
import { type FilterTab, FilterTabs } from '@/components/filter-tabs'
import { OutcomeBar } from '@/components/outcome-bar'
import { ParamsChip } from '@/components/params-chip'
import { RunCounts } from '@/components/run-counts'
import { RunStrip } from '@/components/run-strip'
import { ESTIMATED_DURATION_HINT, formatRunDuration, formatWhen, runStatusDot } from '@/lib/format'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const RUNS_PER_PAGE = 20
const {
  branch: branchSchema,
  cursor: cursorSchema,
  status: statusSchema,
} = runsListInputSchema.shape

const STATUSES = [
  { key: 'passed', label: 'Passed' },
  { key: 'failed', label: 'Failed' },
  { key: 'canceled', label: 'Canceled' },
  { key: 'running', label: 'Running' },
] as const

const count = (value: number, noun: string): string =>
  `${value.toLocaleString('en-US')} ${noun}${value === 1 ? '' : 's'}`

const inOneLine = (error: string | null): string =>
  error?.replace(/\s+/g, ' ').trim() || 'no reason recorded'

const describeTrace = (trace: IncompleteTrace, showReason: boolean): string => {
  const refused =
    trace.lateSpans > 0
      ? `, and ${count(trace.lateSpans, 'span')} sent after that were refused`
      : ''
  if (trace.state === 'expired') {
    return `its test.run span never arrived, so the ${count(trace.spans, 'span')} held for it were discarded${refused}`
  }
  if (trace.state === 'failed') {
    return `could not be assembled${showReason ? `: ${inOneLine(trace.lastError)}` : ''}${refused}`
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
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { projectId } = await params
  const query = await searchParams
  const branch = branchSchema.safeParse(query.branch).data
  const cursor = cursorSchema.safeParse(query.cursor).data
  const status = statusSchema.safeParse(query.status).data
  const { project, isMember } = await requireProjectViewer(projectId)
  const showReason = isMember && canManage(project.role)

  const [{ items, nextCursor }, ingestion] = await Promise.all([
    listRuns(prisma, projectId, {
      limit: RUNS_PER_PAGE,
      ...(cursor ? { cursor } : {}),
      ...(branch ? { branch } : {}),
      ...(status ? { status } : {}),
    }),
    getIngestionHealth(prisma, projectId),
  ])

  const base = `/projects/${projectId}/runs`
  const listHref = (over: Record<string, string | undefined>): string => {
    const wanted = Object.entries({ branch, status, ...over }).flatMap(([name, value]) =>
      value ? [`${name}=${encodeURIComponent(value)}`] : [],
    )
    return wanted.length > 0 ? `${base}?${wanted.join('&')}` : base
  }
  const tabs: FilterTab[] = [
    { key: 'all', label: 'All', href: listHref({ status: undefined }) },
    ...STATUSES.map(({ key, label }) => ({ key, label, href: listHref({ status: key }) })),
  ]

  return (
    <>
      <h1 className="page-title">Runs</h1>

      <p className="page-subtitle">
        {branch ? (
          <>
            Filtered to <span className="mono">{branch}</span> ·{' '}
            <AppLink href={listHref({ branch: undefined })} style={{ color: 'var(--accent)' }}>
              clear
            </AppLink>
          </>
        ) : (
          'Every CI run ingested for this project, newest first.'
        )}
      </p>

      <FilterTabs label="Status of the run" tabs={tabs} chosen={status ?? 'all'} live />

      {ingestion.failed > 0 ? (
        <div className="error-box">
          <strong>
            {ingestion.failed} run{ingestion.failed === 1 ? '' : 's'} could not be processed
          </strong>
          <p style={{ fontSize: '0.85rem', margin: '0.35rem 0 0.5rem' }}>
            These were accepted by the API but failed every retry, so they are missing from the list
            below.{showReason ? null : ' Owners and admins of the project see the reason here.'}
          </p>
          <ul style={{ fontSize: '0.8rem', margin: 0, paddingLeft: '1.1rem' }}>
            {ingestion.recent.map((job) => (
              <li key={job.id}>
                <span className="mono">{job.idempotencyKey}</span>
                {showReason ? ` — ${inOneLine(job.lastError)}` : null}{' '}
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
                {describeTrace(trace, showReason)}
                {trace.settledAt ? (
                  <span className="muted"> ({formatWhen(trace.settledAt)})</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {items.length > 1 ? (
        <div className="card run-card">
          <RunStrip runs={items} slots={RUNS_PER_PAGE} runHref={(id) => `${base}/${id}`} />
        </div>
      ) : null}

      <div className="card">
        {items.length === 0 && (status || branch || cursor) ? (
          <div className="empty">
            <p>
              No {cursor ? 'older ' : ''}
              {status ? `${status} ` : ''}runs
              {branch ? (
                <>
                  {' '}
                  of <span className="mono">{branch}</span>
                </>
              ) : null}
              .
            </p>
            <p>
              <AppLink href={base} className="link">
                Show every run
              </AppLink>
            </p>
          </div>
        ) : items.length === 0 ? (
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
                <th>Attempts</th>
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
                  <td className="mono name">
                    <AppLink href={`${base}/${run.id}`} className="run-link">
                      {run.commitSha.slice(0, 7)}
                    </AppLink>
                    <ParamsChip label={run.variant} />
                  </td>
                  <td className="name stack-main">
                    <AppLink href={listHref({ branch: run.branch })} className="mono">
                      {run.branch}
                    </AppLink>
                    {run.prNumber ? <span className="muted"> #{run.prNumber}</span> : null}
                  </td>
                  <td data-label="Attempts">
                    {run.counts.total === 0 && run.status === 'failed' ? (
                      <span className="muted">no tests ran</span>
                    ) : (
                      <>
                        <OutcomeBar counts={run.counts} />
                        <RunCounts counts={run.counts} />
                      </>
                    )}
                  </td>
                  <td className="muted nowrap" data-label="Duration">
                    {run.durationEstimated ? (
                      <span title={ESTIMATED_DURATION_HINT}>
                        ~{formatRunDuration(run.durationMs)}
                      </span>
                    ) : (
                      formatRunDuration(run.durationMs)
                    )}
                  </td>
                  <td className="muted nowrap">{formatWhen(run.startedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {nextCursor ? (
        <div className="pager">
          <AppLink className="btn btn-secondary" href={listHref({ cursor: nextCursor })}>
            Next page
          </AppLink>
        </div>
      ) : null}
    </>
  )
}
