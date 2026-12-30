import { matchCodeowners, parseCodeowners } from '@flakemetry/core'
import { getPrismaClient } from '@flakemetry/db'
import {
  canContribute,
  findMergeCandidates,
  getClusterImpact,
  getEffectiveProjectPolicy,
  getExecutionCluster,
  getExecutionRca,
  getFlakeBisect,
  getMissingAnalysis,
  getParamBuckets,
  getRcaFeedback,
  getTest,
  listPluginSignals,
  MERGE_CANDIDATE_LIMIT,
  teamsByHandle,
  TEST_HISTORY_LIMIT,
} from '@flakemetry/queries'
import { notFound } from 'next/navigation'

import { ActionForm, FormSelect } from '@/components/action-form'
import { AppLink } from '@/components/app-link'
import { ChosenTry } from '@/components/chosen-try'
import { HistoryStrip } from '@/components/history-strip'
import { ParamsChip } from '@/components/params-chip'
import { RcaMissing } from '@/components/rca-missing'
import { RcaPanel } from '@/components/rca-panel'
import { ReasonCodes, ScoreBadge } from '@/components/score'
import { TestErrors } from '@/components/test-errors'
import { mergeTestIdentity, splitTestIdentity, unmergeTestIdentity } from '@/lib/actions/identity'
import { setTestQuarantine } from '@/lib/actions/quarantine'
import { updateClusterKnownIssue } from '@/lib/actions/rca'
import { formatExecutionDuration, formatPercent, formatWhen, testLocation } from '@/lib/format'
import { isId } from '@/lib/ids'
import { paramLabels } from '@/lib/param-labels'
import { describeRelatedFailures } from '@/lib/related-failures'
import { errorsOf, neighboursOf } from '@/lib/test-history'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const statusTone: Record<string, string> = {
  pass: 'var(--pass)',
  fail: 'var(--fail)',
  flaky: 'var(--flaky)',
  skip: 'var(--skip)',
}

export default async function TestDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; testId: string }>
  searchParams: Promise<{ execution?: string | string[] }>
}) {
  const { projectId, testId } = await params
  const { execution: selectedExecutionId } = await searchParams
  const { project: access, user, isMember } = await requireProjectViewer(projectId)
  const canSplit = isMember && (access.role === 'owner' || access.role === 'admin')

  if (!isId(testId)) notFound()
  const [test, project, policy] = await Promise.all([
    getTest(prisma, projectId, testId, TEST_HISTORY_LIMIT),
    prisma.project.findUnique({ where: { id: projectId }, select: { codeowners: true } }),
    getEffectiveProjectPolicy(prisma, projectId),
  ])
  if (!test) notFound()

  const owners = project?.codeowners
    ? matchCodeowners(parseCodeowners(project.codeowners), test.filePath)
    : []
  const [bisect, tracker, ownerTeams, mergeCandidates, paramBuckets, pluginSignals] =
    await Promise.all([
      getFlakeBisect(prisma, projectId, testId),
      prisma.trackerIssue.findUnique({
        where: { testIdentityId: testId },
        select: { url: true, externalId: true, state: true },
      }),
      teamsByHandle(prisma, access.orgId, isMember ? owners : []),
      canSplit ? findMergeCandidates(prisma, projectId, testId) : [],
      getParamBuckets(prisma, projectId, testId),
      listPluginSignals(prisma, projectId, testId),
    ])
  const bar = policy.effective.flakyThreshold.value

  const timeline = [...test.history].reverse()
  const chosen =
    timeline.find((point) => point.executionId === selectedExecutionId) ??
    timeline.find((point) => point.status === 'fail') ??
    null
  const selected = chosen?.status === 'fail' ? chosen : null
  const errors = errorsOf(test.history)
  const [rca, cluster, executionCluster] = selected
    ? await Promise.all([
        getExecutionRca(prisma, projectId, selected.executionId, TEST_HISTORY_LIMIT),
        getClusterImpact(prisma, projectId, selected.executionId),
        getExecutionCluster(prisma, projectId, selected.executionId),
      ])
    : [null, null, null]
  const rcaReport = rca?.report ?? null
  const missingAnalysis =
    selected && !rcaReport
      ? await getMissingAnalysis(prisma, projectId, selected.executionId)
      : null
  const rcaFeedback =
    rcaReport && user && isMember && canContribute(access.role)
      ? await getRcaFeedback(prisma, rcaReport.id, user.id).then((existing) => ({
          reportId: rcaReport.id,
          projectId,
          testId,
          verdict: existing?.verdict ?? null,
          correction: existing?.correction ?? null,
        }))
      : null
  const labels = await paramLabels(projectId, [
    testId,
    ...mergeCandidates.map((candidate) => candidate.id),
    ...(cluster?.tests.map((related) => related.testIdentityId) ?? []),
    ...(rca?.writtenFor?.retained ? [rca.writtenFor.testIdentityId] : []),
  ])

  const rcaOccurrence =
    rca?.writtenFor && selected
      ? {
          writtenFor: rca.writtenFor,
          testParams: rca.writtenFor.retained
            ? labels.get(rca.writtenFor.testIdentityId)
            : undefined,
          shown: { testIdentityId: testId, startedAt: selected.startedAt },
          projectId,
        }
      : null

  const base = `/projects/${projectId}/tests/${testId}`
  const tryHref = (executionId: string): string => `?execution=${executionId}`

  return (
    <>
      <div className="row-between">
        <div>
          <h1 className="page-title">
            {test.title}
            <ParamsChip label={labels.get(testId)} />
          </h1>
          <p className="page-subtitle" style={{ marginBottom: 0 }}>
            <span className="mono">{testLocation(test.suite, test.filePath)}</span>
            {owners.length > 0 ? (
              <>
                {' · '}
                {owners.map((ownerHandle) => (
                  <a
                    key={ownerHandle}
                    href={`/projects/${projectId}/flaky?owner=${encodeURIComponent(ownerHandle)}`}
                    className="mono"
                    style={{ marginRight: '0.4rem' }}
                    title={
                      ownerTeams.has(ownerHandle)
                        ? `The ${ownerTeams.get(ownerHandle)} team in Flakemetry`
                        : undefined
                    }
                  >
                    {ownerHandle}
                    {ownerTeams.has(ownerHandle) ? (
                      <span className="muted"> ({ownerTeams.get(ownerHandle)})</span>
                    ) : null}
                  </a>
                ))}
              </>
            ) : null}
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '1.6rem' }}>
            <ScoreBadge score={test.score} threshold={bar} />
          </div>
          {test.quarantined ? <span className="pill pill-quarantined">quarantined</span> : null}
          {test.quarantineOverride ? (
            <div className="muted" style={{ marginTop: '0.3rem', fontSize: '0.78rem' }}>
              set by hand
            </div>
          ) : null}
          {tracker ? (
            <div style={{ marginTop: '0.4rem', fontSize: '0.82rem' }}>
              <a href={tracker.url} target="_blank" rel="noreferrer">
                #{tracker.externalId}
              </a>{' '}
              <span className="muted">({tracker.state})</span>
            </div>
          ) : null}
        </div>
      </div>

      <p className="muted" style={{ fontSize: '0.78rem', margin: '0.4rem 0 1rem' }}>
        Times are UTC.
      </p>

      <div className="card history">
        <h2 className="card-title">
          {timeline.length === 1 ? 'Last execution' : `Last ${timeline.length} executions`}
        </h2>
        <HistoryStrip
          history={test.history}
          slots={TEST_HISTORY_LIMIT}
          chosen={chosen?.executionId}
          tryHref={tryHref}
        />
      </div>

      <div className="test-layout">
        <div className="test-side stack">
          <div className="card">
            <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
              Why this score
            </div>
            <ReasonCodes codes={test.reasonCodes} />
          </div>

          {bisect.window ? (
            <div className="card">
              <div className="rca-label">Introduced by</div>
              {bisect.verdict === 'no-code-change' ? (
                <>
                  <p style={{ margin: '0.4rem 0' }}>
                    No commit. It passed and then failed on{' '}
                    <span className="mono">{bisect.window.firstBadRun.commitSha.slice(0, 10)}</span>
                    , so the code did not change between those runs.
                  </p>
                  <p className="muted" style={{ fontSize: '0.82rem', marginBottom: 0 }}>
                    It first failed on {formatWhen(bisect.window.firstBadRun.startedAt)}, after{' '}
                    {bisect.window.stableRunsBefore} green runs in a row. Look at what can differ
                    between runs of one commit: timing, test data, the environment or a dependency.
                  </p>
                </>
              ) : (
                <>
                  {bisect.verdict === 'identified' && bisect.suspects[0] ? (
                    <p style={{ margin: '0.4rem 0' }}>
                      If a commit caused this, it was{' '}
                      <span className="mono">{bisect.suspects[0].commitSha.slice(0, 10)}</span>.
                    </p>
                  ) : (
                    <p style={{ margin: '0.4rem 0' }}>
                      {bisect.verdict === 'narrowed'
                        ? 'Narrowed to a handful of commits.'
                        : 'Could not narrow this down.'}
                    </p>
                  )}
                  <p className="muted" style={{ fontSize: '0.82rem' }}>
                    {bisect.reason}. Last green was{' '}
                    <span className="mono">
                      {bisect.window.lastGoodRun?.commitSha.slice(0, 10) ?? 'unknown'}
                    </span>
                    ; first failure on{' '}
                    <span className="mono">{bisect.window.firstBadRun.commitSha.slice(0, 10)}</span>
                    .
                  </p>
                  {bisect.suspects.length > 1 ? (
                    <p className="muted" style={{ fontSize: '0.8rem' }}>
                      Suspects, newest first:{' '}
                      {bisect.suspects.map((suspect, index) => (
                        <span key={suspect.commitSha}>
                          {index > 0 ? ', ' : ''}
                          <span className="mono">{suspect.commitSha.slice(0, 10)}</span>
                        </span>
                      ))}
                    </p>
                  ) : null}
                  <p className="muted" style={{ fontSize: '0.78rem' }}>
                    Ranked by how close each commit ran to the failure. Flakemetry ingests test
                    results, not source control, so it cannot tell which commit touched this file.
                  </p>
                </>
              )}
            </div>
          ) : null}

          {pluginSignals.length > 0 ? (
            <div className="card">
              <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
                Plugin signals
              </div>
              <table>
                <tbody>
                  {pluginSignals.map((signal) => (
                    <tr key={`${signal.plugin}:${signal.code}`}>
                      <td className="name">
                        <span
                          className="mono"
                          style={{
                            color: signal.severity === 'warning' ? 'var(--flaky)' : undefined,
                          }}
                        >
                          {signal.code}
                        </span>
                      </td>
                      <td className="name">{signal.message}</td>
                      <td className="muted name">
                        {signal.plugin} · {formatWhen(signal.updatedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>

        <div className="test-main stack">
          {chosen ? (
            <ChosenTry
              chosen={chosen}
              neighbours={neighboursOf(test.history, chosen)}
              tryHref={tryHref}
              runHref={`/projects/${projectId}/runs/${chosen.runId}`}
              traceHref={`${base}/executions/${chosen.executionId}`}
            />
          ) : null}
          {rcaReport ? (
            <RcaPanel
              report={rcaReport}
              feedback={rcaFeedback}
              occurrence={rcaOccurrence}
              knownIssue={rca?.knownIssue ?? null}
            />
          ) : null}
          {missingAnalysis ? <RcaMissing missing={missingAnalysis} /> : null}

          {errors.length > 1 || (errors[0]?.tries.length ?? 0) > 1 ? (
            <TestErrors
              errors={errors}
              history={test.history}
              chosen={chosen?.executionId}
              tryHref={tryHref}
            />
          ) : null}
          {cluster ? (
            <div className="card">
              <div className="row-between" style={{ marginBottom: '0.6rem' }}>
                <strong>Related failures</strong>
                <span className="muted" style={{ fontSize: '0.8rem' }}>
                  same error cluster · {cluster.occurrenceCount.toLocaleString()} occurrence
                  {cluster.occurrenceCount === 1 ? '' : 's'}
                </span>
              </div>
              <p className="muted" style={{ marginBottom: '0.6rem' }}>
                {describeRelatedFailures(cluster)}
              </p>
              <ul className="reasons reasons-of-names">
                {cluster.tests.map((related) => (
                  <li key={related.testIdentityId}>
                    <AppLink href={`/projects/${projectId}/tests/${related.testIdentityId}`}>
                      {related.title}
                      <ParamsChip label={labels.get(related.testIdentityId)} />
                    </AppLink>
                    <span className="mono muted" style={{ fontSize: '0.8rem' }}>
                      {' '}
                      · {testLocation(related.suite, related.filePath)}
                      {related.failedInSameRun ? ' · this run' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {paramBuckets ? (
            <div className="card">
              <div className="row-between" style={{ marginBottom: '0.6rem' }}>
                <div className="rca-label">Parameterized variants</div>
                <span className="muted" style={{ fontSize: '0.8rem' }}>
                  {paramBuckets.buckets.length} variants ·{' '}
                  {formatPercent(paramBuckets.totals.passRate)} pass across{' '}
                  {paramBuckets.totals.ran.toLocaleString()}{' '}
                  {paramBuckets.totals.ran === 1 ? 'execution' : 'executions'}
                  {paramBuckets.totals.skipped > 0
                    ? `, ${paramBuckets.totals.skipped.toLocaleString()} skipped`
                    : ''}
                </span>
              </div>
              <p className="muted" style={{ fontSize: '0.8rem', marginBottom: '0.6rem' }}>
                This test runs once per parameter set. Each variant keeps its own identity and
                score, so one bad input never drags the others down — the roll-up below shows which
                one is actually failing.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Parameters</th>
                    <th style={{ textAlign: 'right' }}>Score</th>
                    <th style={{ textAlign: 'right' }}>Executions</th>
                    <th style={{ textAlign: 'right' }}>Failed</th>
                    <th style={{ textAlign: 'right' }}>Flaky</th>
                  </tr>
                </thead>
                <tbody>
                  {paramBuckets.buckets.map((bucket) => (
                    <tr key={bucket.id}>
                      <td className="mono name" style={{ fontSize: '0.74rem' }}>
                        {bucket.id === testId ? (
                          <strong>{bucket.label}</strong>
                        ) : (
                          <AppLink href={`/projects/${projectId}/tests/${bucket.id}`}>
                            {bucket.label}
                          </AppLink>
                        )}
                        {bucket.quarantined ? (
                          <span className="pill pill-quarantined" style={{ marginLeft: '0.4rem' }}>
                            quarantined
                          </span>
                        ) : null}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <ScoreBadge score={bucket.score} threshold={bar} />
                      </td>
                      <td style={{ textAlign: 'right' }} className="muted">
                        {bucket.total}
                      </td>
                      <td
                        style={{
                          textAlign: 'right',
                          color: bucket.failed > 0 ? 'var(--fail)' : undefined,
                        }}
                      >
                        {bucket.failed}
                      </td>
                      <td
                        style={{
                          textAlign: 'right',
                          color: bucket.flaky > 0 ? 'var(--flaky)' : undefined,
                        }}
                      >
                        {bucket.flaky}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <div className="card">
            <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
              Executions
            </div>
            {timeline.length === 0 ? (
              <div className="empty">No executions recorded.</div>
            ) : (
              <table className="table-stack">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Attempt</th>
                    <th>Commit</th>
                    <th>Branch</th>
                    <th>Duration</th>
                    <th>When</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {timeline.map((point) => (
                    <tr
                      key={point.executionId}
                      id={`execution-${point.executionId}`}
                      aria-current={chosen?.executionId === point.executionId ? 'true' : undefined}
                      style={
                        chosen?.executionId === point.executionId
                          ? { background: 'var(--surface-2)' }
                          : undefined
                      }
                    >
                      <td style={{ color: statusTone[point.status], fontWeight: 600 }}>
                        {point.status}
                      </td>
                      <td className="muted">#{point.attempt}</td>
                      <td className="mono">
                        <AppLink
                          href={`/projects/${projectId}/runs/${point.runId}`}
                          className="run-link"
                        >
                          {point.commitSha.slice(0, 7)}
                        </AppLink>
                      </td>
                      <td className="mono muted name">{point.branch}</td>
                      <td className="muted nowrap">{formatExecutionDuration(point)}</td>
                      <td className="muted nowrap">{formatWhen(point.startedAt)}</td>
                      <td style={{ textAlign: 'right' }}>
                        {point.status === 'fail' ? (
                          <AppLink
                            href={tryHref(point.executionId)}
                            style={{
                              color: 'var(--accent)',
                              fontSize: '0.85rem',
                              marginRight: '0.9rem',
                            }}
                          >
                            {point.hasRca ? 'View RCA' : 'Inspect'}
                          </AppLink>
                        ) : null}
                        {point.hasSpans || point.hasArtifacts ? (
                          <AppLink
                            href={`${base}/executions/${point.executionId}`}
                            style={{ color: 'var(--accent)', fontSize: '0.85rem' }}
                          >
                            {point.hasSpans ? 'Trace' : 'Artifacts'}
                          </AppLink>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {test.aliases.length > 0 || test.stitches.length > 0 || canSplit ? (
            <div className="card">
              <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
                Identity &amp; stitch history
              </div>
              <p className="muted" style={{ fontSize: '0.8rem', marginBottom: '0.6rem' }}>
                This identity keeps its history across {test.aliases.length} prior fingerprint
                {test.aliases.length === 1 ? '' : 's'}. Each stitch links a moved or renamed test so
                its flaky score does not reset — a low-confidence rename is worth auditing.
                {canSplit ? ' Split an over-eager stitch to give it back its own identity.' : ''}
              </p>
              {test.stitches.length === 0 ? (
                <div className="muted">No stitches recorded for this test.</div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Kind</th>
                      <th>Change</th>
                      <th style={{ textAlign: 'right' }}>Confidence</th>
                      {canSplit ? <th style={{ textAlign: 'right' }}>Action</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {test.stitches.map((stitch, index) => (
                      <tr key={index}>
                        <td className="muted nowrap">
                          {formatWhen(stitch.runStartedAt ?? stitch.createdAt)}
                        </td>
                        <td>
                          <span className={stitch.level === 'L3' ? 'pill pill-candidate' : 'pill'}>
                            {stitch.level === 'L3'
                              ? 'renamed'
                              : stitch.level === 'manual'
                                ? 'merged'
                                : 'moved'}
                          </span>
                        </td>
                        <td className="mono name" style={{ fontSize: '0.74rem' }}>
                          {stitch.level !== 'L2' && stitch.fromTitle
                            ? `${stitch.fromTitle} → ${stitch.toTitle}`
                            : `${stitch.fromFilePath ?? '—'} → ${stitch.toFilePath}`}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            color:
                              stitch.confidence !== null && stitch.confidence < 0.7
                                ? 'var(--flaky)'
                                : undefined,
                          }}
                        >
                          {stitch.confidence !== null
                            ? `${Math.round(stitch.confidence * 100)}%`
                            : '—'}
                        </td>
                        {canSplit ? (
                          <td style={{ textAlign: 'right' }}>
                            {stitch.level === 'manual' ? (
                              index === 0 ? (
                                <ActionForm action={unmergeTestIdentity}>
                                  <input type="hidden" name="projectId" value={projectId} />
                                  <input type="hidden" name="testId" value={testId} />
                                  <button type="submit" className="btn btn-secondary">
                                    undo merge
                                  </button>
                                </ActionForm>
                              ) : (
                                <span className="muted" style={{ fontSize: '0.74rem' }}>
                                  undo newer first
                                </span>
                              )
                            ) : index === 0 ? (
                              <ActionForm action={splitTestIdentity}>
                                <input type="hidden" name="projectId" value={projectId} />
                                <input type="hidden" name="testId" value={testId} />
                                <input
                                  type="hidden"
                                  name="fingerprint"
                                  value={stitch.fromFingerprint}
                                />
                                <button type="submit" className="btn btn-secondary">
                                  split
                                </button>
                              </ActionForm>
                            ) : (
                              <span className="muted" style={{ fontSize: '0.74rem' }}>
                                split newer first
                              </span>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {canSplit && mergeCandidates.length > 0 ? (
                <div
                  style={{
                    marginTop: '1rem',
                    borderTop: '1px solid var(--border)',
                    paddingTop: '1rem',
                  }}
                >
                  <div className="rca-label" style={{ marginBottom: '0.4rem' }}>
                    Merge a missed rename
                  </div>
                  <p className="muted" style={{ fontSize: '0.8rem', marginBottom: '0.6rem' }}>
                    If the engine missed a rename and split one test in two, fold the other
                    test&apos;s history into this one. The other identity is consumed; this page
                    keeps both histories.
                    {mergeCandidates.length === MERGE_CANDIDATE_LIMIT
                      ? ` The list has the ${MERGE_CANDIDATE_LIMIT} tests of this suite that fit best.`
                      : ''}
                  </p>
                  <ActionForm
                    action={mergeTestIdentity}
                    className="row-between"
                    style={{ gap: '0.6rem' }}
                  >
                    <input type="hidden" name="projectId" value={projectId} />
                    <input type="hidden" name="testId" value={testId} />
                    <FormSelect
                      name="sourceId"
                      required
                      aria-label="Test to fold in"
                      style={{ flex: 1, minWidth: 0 }}
                    >
                      <option value="">Choose the test to fold in…</option>
                      {mergeCandidates.map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {[candidate.title, labels.get(candidate.id)].filter(Boolean).join(' · ')}{' '}
                          — {candidate.filePath}
                        </option>
                      ))}
                    </FormSelect>
                    <button type="submit" className="btn btn-secondary">
                      merge
                    </button>
                  </ActionForm>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="test-manage stack">
          {canSplit ? (
            <div className="card">
              <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
                Quarantine
              </div>

              <p className="muted" style={{ marginTop: 0 }}>
                {test.quarantineOverride === 'quarantined'
                  ? 'Quarantined by hand. The scorer will not release it, however green it gets, until you hand it back.'
                  : test.quarantineOverride === 'released'
                    ? 'Released by hand. The scorer will not quarantine it again, however flaky it gets, until you hand it back.'
                    : test.quarantined
                      ? 'Quarantined by the scorer. It stops failing the build while its score stays above the threshold.'
                      : 'The scorer decides. It quarantines this test if the score crosses the threshold.'}
                {test.quarantineReason ? (
                  <>
                    {' '}
                    <span className="mono">{test.quarantineReason}</span>
                  </>
                ) : null}
              </p>

              {canSplit ? (
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                  {test.quarantined ? (
                    <form action={setTestQuarantine} style={{ display: 'flex', gap: '0.5rem' }}>
                      <input type="hidden" name="projectId" value={projectId} />
                      <input type="hidden" name="testId" value={testId} />
                      <input type="hidden" name="decision" value="released" />
                      <button className="btn" type="submit">
                        Release
                      </button>
                    </form>
                  ) : (
                    <form action={setTestQuarantine} style={{ display: 'flex', gap: '0.5rem' }}>
                      <input type="hidden" name="projectId" value={projectId} />
                      <input type="hidden" name="testId" value={testId} />
                      <input type="hidden" name="decision" value="quarantined" />
                      <input name="reason" placeholder="Why (optional)" />
                      <button
                        className="btn btn-danger"
                        type="submit"
                        style={{ whiteSpace: 'nowrap' }}
                      >
                        Quarantine
                      </button>
                    </form>
                  )}

                  {test.quarantineOverride ? (
                    <form action={setTestQuarantine}>
                      <input type="hidden" name="projectId" value={projectId} />
                      <input type="hidden" name="testId" value={testId} />
                      <input type="hidden" name="decision" value="auto" />
                      <button className="btn" type="submit">
                        Hand back to the scorer
                      </button>
                    </form>
                  ) : null}
                </div>
              ) : null}

              {test.quarantineOverride ? (
                <p className="muted" style={{ fontSize: '0.82rem', marginBottom: 0 }}>
                  Handing it back leaves the current state alone; the scorer takes over from the
                  next run.
                </p>
              ) : null}
            </div>
          ) : null}

          {executionCluster && canSplit ? (
            <div className="card">
              <div className="row-between" style={{ marginBottom: '0.6rem' }}>
                <strong>Known issue</strong>
                {executionCluster.knownIssueRef ? (
                  <span className="mono" style={{ fontSize: '0.8rem' }}>
                    {executionCluster.knownIssueRef}
                  </span>
                ) : null}
              </div>
              <p className="muted" style={{ marginBottom: '0.6rem' }}>
                Marking this error cluster as a known issue labels every future failure that lands
                in it and skips the cost of analysing it again. Clear the field to undo.
              </p>
              <form
                action={updateClusterKnownIssue}
                className="row-between"
                style={{ gap: '0.5rem' }}
              >
                <input type="hidden" name="projectId" value={projectId} />
                <input type="hidden" name="testId" value={testId} />
                <input type="hidden" name="clusterId" value={executionCluster.clusterId} />
                <input
                  className="input mono"
                  name="knownIssueRef"
                  placeholder="JIRA-123 or a tracker URL"
                  defaultValue={executionCluster.knownIssueRef ?? ''}
                  style={{ flex: 1 }}
                />
                <button className="btn" type="submit">
                  Save
                </button>
              </form>
            </div>
          ) : null}
        </div>
      </div>
    </>
  )
}
