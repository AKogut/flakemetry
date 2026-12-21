import type { ExecutionListItem, RunDetail } from '@flakemetry/contracts'
import { SET_ASIDE_REASON, type SetAsideKind } from '@flakemetry/core'
import { getPrismaClient } from '@flakemetry/db'
import { getRun, inTestHistory, TEST_HISTORY_LIMIT } from '@flakemetry/queries'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'

import { ParamsChip } from '@/components/params-chip'
import {
  ESTIMATED_DURATION_HINT,
  formatExecutionDuration,
  formatRunDuration,
  formatWhen,
  runStatusDot,
  testLocation,
} from '@/lib/format'
import { isId } from '@/lib/ids'
import { paramLabels } from '@/lib/param-labels'
import {
  type CountMeaning,
  describeCounts,
  errorHead,
  explainVerdict,
  groupRunTests,
  missingExecutions,
  type RunTest,
  TESTS_SHOWN_PER_GROUP,
} from '@/lib/run-tests'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const CI_PROVIDERS: Record<string, string> = {
  github_actions: 'GitHub Actions',
  gitlab_ci: 'GitLab CI',
  circleci: 'CircleCI',
  jenkins: 'Jenkins',
  local: 'Local',
  other: 'Other CI',
}

const STATUS_WORD: Record<string, string> = {
  pass: 'passed',
  fail: 'failed',
  flaky: 'passed on retry',
  skip: 'skipped',
}

const STATUS_TONE: Record<string, string> = {
  pass: 'var(--pass)',
  fail: 'var(--fail)',
  flaky: 'var(--flaky)',
  skip: 'var(--skip)',
}

const COUNT_TONE: Record<CountMeaning['key'], string> = {
  passed: 'count-pass',
  failed: 'count-fail',
  flaky: 'count-flaky',
  skipped: 'count-skip',
}

interface View {
  labels: Map<string, string>
  testHref: (execution: ExecutionListItem) => string
  traceHref: (execution: ExecutionListItem) => string
  durationKnown: boolean
}

const durationOf = (execution: ExecutionListItem, view: View): string =>
  formatExecutionDuration({ ...execution, durationKnown: view.durationKnown })

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="run-fact">
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
)

const TraceLink = ({ execution, view }: { execution: ExecutionListItem; view: View }) =>
  execution.hasSpans || execution.artifacts.length > 0 ? (
    <a href={view.traceHref(execution)} className="run-action">
      {execution.hasSpans ? 'Trace' : 'Artifacts'}
    </a>
  ) : null

const SetAsideNote = ({ kind }: { kind: SetAsideKind }) => (
  <p className="run-set-aside">
    <span className="reason-code">{SET_ASIDE_REASON[kind].code}</span>
    <span>Not counted, because {SET_ASIDE_REASON[kind].because}.</span>
  </p>
)

const Attempt = ({ execution, view }: { execution: ExecutionListItem; view: View }) => {
  const error = execution.status === 'fail' ? errorHead(execution.errorMessage) : null
  return (
    <li className="run-attempt">
      <div className="run-attempt-line">
        <a href={view.testHref(execution)}>attempt #{execution.attempt}</a>
        <span style={{ color: STATUS_TONE[execution.status], fontWeight: 600 }}>
          {STATUS_WORD[execution.status] ?? execution.status}
        </span>
        {execution.status !== 'skip' ? (
          <span className="muted">{durationOf(execution, view)}</span>
        ) : null}
        <TraceLink execution={execution} view={view} />
      </div>
      {error ? <div className="error-box mono run-error">{error}</div> : null}
      {execution.setAside === 'shared' ? <SetAsideNote kind="shared" /> : null}
    </li>
  )
}

const TestRow = ({ test, view }: { test: RunTest; view: View }) => {
  const label = view.labels.get(test.testIdentityId)
  const error = test.outcome === 'failed' ? errorHead(test.shown.errorMessage) : null
  const failedAttempts = test.attempts.filter((attempt) => attempt.status === 'fail').length
  return (
    <li className="run-test">
      <div className="run-test-line">
        <a href={view.testHref(test.shown)} className="run-test-title">
          {test.title}
          <ParamsChip label={label} />
        </a>
        <span className="mono muted run-test-where">{testLocation(test.suite, test.filePath)}</span>
      </div>
      {test.outcome === 'flaky' ? (
        <ol
          className="run-attempts"
          aria-label={`Attempts of ${[test.title, label].filter(Boolean).join(' ')}`}
        >
          {test.attempts.map((attempt) => (
            <Attempt key={attempt.id} execution={attempt} view={view} />
          ))}
        </ol>
      ) : (
        <div className="run-attempt-line muted">
          {test.outcome === 'failed' ? (
            <span>
              {failedAttempts === 1 ? 'failed once' : `failed all ${failedAttempts} attempts`}
            </span>
          ) : null}
          {test.outcome !== 'skipped' ? <span>{durationOf(test.shown, view)}</span> : null}
          <TraceLink execution={test.shown} view={view} />
        </div>
      )}
      {error ? <div className="error-box mono run-error">{error}</div> : null}
      {test.outcome === 'failed' && test.shown.setAside === 'shared' ? (
        <SetAsideNote kind="shared" />
      ) : null}
    </li>
  )
}

const Bound = ({ shown, total, runId }: { shown: number; total: number; runId: string }) =>
  total > shown ? (
    <p className="muted run-bound">
      Showing the first {shown.toLocaleString('en')} of {total.toLocaleString('en')}, in file order.{' '}
      <span className="mono">GET /v1/runs/{runId}</span> returns every execution.
    </p>
  ) : null

const Group = ({
  title,
  tests,
  view,
  runId,
  note,
  collapsed = false,
}: {
  title: string
  tests: RunTest[]
  view: View
  runId: string
  note?: ReactNode
  collapsed?: boolean
}) => {
  if (tests.length === 0) return null
  const shown = tests.slice(0, TESTS_SHOWN_PER_GROUP)
  const heading = (
    <h2 className="run-group-title" id={`run-group-${title}`}>
      {title} <span className="muted">{tests.length.toLocaleString('en')}</span>
    </h2>
  )
  const body = (
    <>
      {note}
      <ul className="run-tests">
        {shown.map((test) => (
          <TestRow key={test.testIdentityId} test={test} view={view} />
        ))}
      </ul>
      <Bound shown={shown.length} total={tests.length} runId={runId} />
    </>
  )
  return (
    <section className="card run-group" aria-labelledby={`run-group-${title}`}>
      {collapsed ? (
        <details>
          <summary>{heading}</summary>
          {body}
        </details>
      ) : (
        <>
          {heading}
          {body}
        </>
      )}
    </section>
  )
}

const withoutTheVariantOf = (run: RunDetail, labels: Map<string, string>): Map<string, string> =>
  new Map([...labels].filter(([, label]) => label !== run.variant))

const rendered = (groups: RunTest[][]): ExecutionListItem[] => [
  ...new Map(
    groups
      .flatMap((tests) => tests.slice(0, TESTS_SHOWN_PER_GROUP))
      .flatMap((test) => test.attempts)
      .map((execution) => [execution.id, execution]),
  ).values(),
]

const ciLabel = (run: RunDetail) => CI_PROVIDERS[run.ciProvider] ?? run.ciProvider

export default async function RunPage({
  params,
}: {
  params: Promise<{ projectId: string; runId: string }>
}) {
  const { projectId, runId } = await params
  await requireProjectViewer(projectId)

  const run = isId(runId) ? await getRun(prisma, projectId, runId) : null
  if (!run) notFound()

  const tests = groupRunTests(run.executions)
  const verdict = explainVerdict(run, tests)
  const counts = describeCounts(run.counts, tests)
  const missing = missingExecutions(run.counts, tests)
  const shown = rendered([tests.failed, tests.flaky, tests.skipped, tests.passed])
  const [listed, labels] = await Promise.all([
    inTestHistory(prisma, projectId, shown, TEST_HISTORY_LIMIT),
    paramLabels(
      projectId,
      shown.map((execution) => execution.testIdentityId),
    ),
  ])

  const base = `/projects/${projectId}`
  const view: View = {
    labels: withoutTheVariantOf(run, labels),
    testHref: (execution) =>
      `${base}/tests/${execution.testIdentityId}${listed.has(execution.id) ? `?execution=${execution.id}` : ''}`,
    traceHref: (execution) =>
      `${base}/tests/${execution.testIdentityId}/executions/${execution.id}`,
    durationKnown: run.executions.some(
      (execution) => execution.status !== 'skip' && execution.durationMs > 0,
    ),
  }
  const massSetAside = run.executions.filter((execution) => execution.setAside === 'mass').length
  const sharedSetAside = run.executions.filter(
    (execution) => execution.setAside === 'shared',
  ).length

  return (
    <>
      <p className="page-subtitle" style={{ marginBottom: '0.25rem' }}>
        <a href={`${base}/runs`} style={{ color: 'var(--accent)' }}>
          ← Runs
        </a>
      </p>
      <div className="run-head">
        <h1 className="page-title">
          Run <span title={run.commitSha}>{run.commitSha.slice(0, 7)}</span>
          <ParamsChip label={run.variant} />
        </h1>
        <p className="page-subtitle" style={{ marginBottom: 0 }}>
          <span className="mono">{run.branch}</span>
          {run.prNumber ? ` · #${run.prNumber}` : ''} · {formatWhen(run.startedAt)} UTC
        </p>
      </div>

      <div className="card run-card">
        <dl className="run-facts">
          <Fact label="Status">
            <span className="status">
              <span className={`dot ${runStatusDot(run.status)}`} />
              {run.status}
            </span>
          </Fact>
          <Fact label="Commit">
            <span className="mono" title={run.commitSha}>
              {run.commitSha.slice(0, 7)}
            </span>
          </Fact>
          <Fact label="Branch">
            <a href={`${base}/runs?branch=${encodeURIComponent(run.branch)}`} className="mono">
              {run.branch}
            </a>
            {run.prNumber ? <span className="muted"> #{run.prNumber}</span> : null}
          </Fact>
          {run.variant ? <Fact label="Variant">{run.variant}</Fact> : null}
          <Fact label="CI">
            {ciLabel(run)}
            {run.ciRunId ? (
              <>
                {' · '}
                {run.ciRunUrl ? (
                  <a href={run.ciRunUrl} className="run-action" rel="noreferrer">
                    run {run.ciRunId}
                  </a>
                ) : (
                  <span className="mono">run {run.ciRunId}</span>
                )}
              </>
            ) : null}
          </Fact>
          <Fact label="Trigger">{run.trigger.replace(/_/g, ' ')}</Fact>
          {run.shardIndex ? (
            <Fact label="Shard">
              {run.shardIndex}
              {run.shardTotal ? ` of ${run.shardTotal}` : ''}
            </Fact>
          ) : null}
          <Fact label="Started (UTC)">{formatWhen(run.startedAt)}</Fact>
          <Fact label="Duration">
            {run.durationEstimated ? (
              <span title={ESTIMATED_DURATION_HINT}>~{formatRunDuration(run.durationMs)}</span>
            ) : (
              formatRunDuration(run.durationMs)
            )}
          </Fact>
        </dl>
      </div>

      <div className="run-verdict" data-tone={verdict.tone}>
        <strong>{verdict.headline}.</strong> {verdict.reason}
      </div>

      {run.counts.total > 0 ? (
        <section className="card run-card" aria-labelledby="run-counts">
          <h2 className="run-group-title" id="run-counts">
            What the counts mean
          </h2>
          <ul className="run-counts">
            {counts.map((entry) => (
              <li key={entry.key} className="run-count">
                <span className={`run-count-value ${COUNT_TONE[entry.key]}`}>
                  {entry.value.toLocaleString('en')}
                </span>
                <span className="run-count-label">{entry.label}</span>
                <span className="muted run-count-meaning">{entry.meaning}</span>
              </li>
            ))}
          </ul>
          <p className="muted run-bound" style={{ marginBottom: 0 }}>
            Each number counts attempts, as the runs list does, so a test retried twice counts three
            times.
          </p>
        </section>
      ) : null}

      {massSetAside > 0 ? (
        <div className="run-set-aside-box">
          <span className="reason-code">{SET_ASIDE_REASON.mass.code}</span>
          <span>
            {massSetAside === 1 ? '1 failure' : `${massSetAside.toLocaleString('en')} failures`} not
            counted, because {SET_ASIDE_REASON.mass.because}.
          </span>
        </div>
      ) : null}

      {missing > 0 ? (
        <div className="notice-box">
          {missing === run.counts.total
            ? 'None of this run’s executions are stored any more'
            : `${missing.toLocaleString('en')} of this run’s ${run.counts.total.toLocaleString('en')} executions are no longer stored`}
          , because retention or an erasure removed them. The counts are from when the run was
          ingested, and the lists below leave out what is gone.
        </div>
      ) : null}

      <Group
        title="Failed"
        tests={tests.failed}
        view={view}
        runId={run.id}
        note={
          sharedSetAside > 0 ? (
            <p className="run-set-aside run-group-note">
              <span className="reason-code">{SET_ASIDE_REASON.shared.code}</span>
              <span>
                {sharedSetAside === 1
                  ? '1 of these failures is'
                  : `${sharedSetAside.toLocaleString('en')} of these failures are`}{' '}
                not counted towards a flaky score. Each says why.
              </span>
            </p>
          ) : undefined
        }
      />
      <Group title="Flaky" tests={tests.flaky} view={view} runId={run.id} />
      <Group title="Skipped" tests={tests.skipped} view={view} runId={run.id} />
      <Group title="Passed" tests={tests.passed} view={view} runId={run.id} collapsed />
    </>
  )
}
