import { getPrismaClient } from '@flakemetry/db'
import { getExecutionTrace, signArtifacts } from '@flakemetry/queries'
import { projectArtifactPrefix, resolveObjectStore } from '@flakemetry/storage'
import { notFound } from 'next/navigation'

import { AppLink } from '@/components/app-link'
import { ParamsChip } from '@/components/params-chip'
import { SharedSetupNote, TraceDurations } from '@/components/trace-duration'
import { TraceWaterfall } from '@/components/trace-waterfall'
import { isId } from '@/lib/ids'
import { paramLabels } from '@/lib/param-labels'
import { traceDuration } from '@/lib/trace-duration'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const statusTone: Record<string, string> = {
  pass: 'var(--pass)',
  fail: 'var(--fail)',
  flaky: 'var(--flaky)',
  skip: 'var(--skip)',
}

export default async function ExecutionTracePage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; testId: string; executionId: string }>
  searchParams: Promise<{ span?: string | string[] }>
}) {
  const { projectId, testId, executionId } = await params
  const { span } = await searchParams
  await requireProjectViewer(projectId)

  const trace = isId(executionId) ? await getExecutionTrace(prisma, projectId, executionId) : null
  if (!trace || trace.testIdentityId !== testId) notFound()

  const signed = await signArtifacts(resolveObjectStore(process.env), trace.artifacts, {
    keyPrefix: projectArtifactPrefix(trace.orgId, projectId),
  })
  const labels = await paramLabels(projectId, [testId])
  const testBase = `/projects/${projectId}/tests/${testId}`
  const duration = traceDuration(trace.durationMs, trace.spans)

  return (
    <>
      <div className="row-between">
        <div>
          <p className="page-subtitle" style={{ marginBottom: '0.25rem' }}>
            <AppLink href={testBase} className="link">
              ← {trace.title}
            </AppLink>
            <ParamsChip label={labels.get(testId)} />
          </p>
          <h1 className="page-title" style={{ marginBottom: 0 }}>
            Trace
          </h1>
          <p className="page-subtitle" style={{ marginBottom: 0 }}>
            <span className="mono">{trace.commitSha.slice(0, 7)}</span> ·{' '}
            <span className="mono muted">{trace.branch}</span> · attempt #{trace.attempt}
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ color: statusTone[trace.status], fontWeight: 600, fontSize: '1.1rem' }}>
            {trace.status}
          </div>
          <TraceDurations {...duration} />
          {trace.hasRca ? (
            <AppLink href={`${testBase}?execution=${trace.id}`} className="link">
              View RCA
            </AppLink>
          ) : null}
        </div>
      </div>

      {trace.errorMessage ? (
        <div className="error-box mono" style={{ marginBottom: '1.25rem' }}>
          {trace.errorMessage}
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
          Span waterfall
        </div>
        <SharedSetupNote {...duration} />
        <TraceWaterfall
          spans={trace.spans}
          rootSpanId={trace.rootSpanId}
          openSpan={trace.spans.find(({ spanId }) => spanId === span)?.spanId ?? null}
        />
      </div>

      {signed.length > 0 ? (
        <div className="card">
          <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
            Artifacts
          </div>
          <div className="artifact-grid">
            {signed.map((artifact, position) => (
              <div key={position} className="artifact">
                {artifact.url && artifact.contentType.startsWith('image/') ? (
                  <a href={artifact.url} target="_blank" rel="noreferrer">
                    <img src={artifact.url} alt={artifact.name} className="artifact-thumb" />
                  </a>
                ) : artifact.url ? (
                  <a href={artifact.url} target="_blank" rel="noreferrer" className="mono">
                    {artifact.name}
                  </a>
                ) : (
                  <span className="mono muted">{artifact.name}</span>
                )}
                <div className="muted" style={{ fontSize: '0.75rem' }}>
                  {artifact.contentType}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </>
  )
}
