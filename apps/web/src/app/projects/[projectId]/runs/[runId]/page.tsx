import type { ExecutionListItem, RunDetail } from '@flakemetry/contracts'
import { SET_ASIDE_REASON, type SetAsideKind } from '@flakemetry/core'
import { getPrismaClient } from '@flakemetry/db'
import { getRun, inTestHistory, TEST_HISTORY_LIMIT } from '@flakemetry/queries'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'

import { AppLink } from '@/components/app-link'
import { ErrorText } from '@/components/error-text'
import { type FilterTab, FilterTabs } from '@/components/filter-tabs'
import { OutcomeBar } from '@/components/outcome-bar'
import { ParamsChip } from '@/components/params-chip'
import { SearchField } from '@/components/search-field'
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
  clusterFailures,
  type CountMeaning,
  describeCounts,
  errorHead,
  explainVerdict,
  type FailureCluster,
  findTests,
  firstOfClusters,
  groupRunTests,
  missingExecutions,
  type RunTest,
  type RunTestOutcome,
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

const KINDS: { key: RunTestOutcome; label: string }[] = [
  { key: 'failed', label: 'Failed' },
  { key: 'flaky', label: 'Flaky' },
  { key: 'skipped', label: 'Skipped' },
  { key: 'passed', label: 'Passed' },
]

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
    <AppLink href={view.traceHref(execution)} className="run-action">
      {execution.hasSpans ? 'Trace' : 'Artifacts'}
    </AppLink>
  ) : null

const SetAsideNote = ({ kind }: { kind: SetAsideKind }) => (
  <p className="run-set-aside">
    <span className="reason-code">{SET_ASIDE_REASON[kind].code}</span>
    <span>Not counted, because {SET_ASIDE_REASON[kind].because}.</span>
  </p>
)

const Attempt = ({ execution, view }: { execution: ExecutionListItem; view: View }) => (
  <li className="run-attempt">
    <div className="run-attempt-line">
      <AppLink href={view.testHref(execution)}>attempt #{execution.attempt}</AppLink>
      <span style={{ color: STATUS_TONE[execution.status], fontWeight: 600 }}>
        {STATUS_WORD[execution.status] ?? execution.status}
      </span>
      {execution.status !== 'skip' ? (
        <span className="muted">{durationOf(execution, view)}</span>
      ) : null}
      <TraceLink execution={execution} view={view} />
    </div>
    {execution.status === 'fail' ? <ErrorText message={execution.errorMessage} /> : null}
    {execution.setAside === 'shared' ? <SetAsideNote kind="shared" /> : null}
  </li>
)

const TestRow = ({
  test,
  view,
  saidAlready = { error: null, setAside: false },
}: {
  test: RunTest
  view: View
  saidAlready?: { error: string | null; setAside: boolean }
}) => {
  const label = view.labels.get(test.testIdentityId)
  const showError =
    test.outcome === 'failed' && errorHead(test.shown.errorMessage) !== saidAlready.error
  const failedAttempts = test.attempts.filter((attempt) => attempt.status === 'fail').length
  return (
    <li className="run-test">
      <div className="run-test-line">
        <AppLink href={view.testHref(test.shown)} className="run-test-title">
          {test.title}
          <ParamsChip label={label} />
        </AppLink>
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
      {showError ? <ErrorText message={test.shown.errorMessage} /> : null}
      {test.outcome === 'failed' && test.shown.setAside === 'shared' && !saidAlready.setAside ? (
        <SetAsideNote kind="shared" />
      ) : null}
    </li>
  )
}

const Bound = ({
  shown,
  total,
  order = 'in file order',
  runId,
}: {
  shown: number
  total: number
  order?: string
  runId: string
}) =>
  total > shown ? (
    <p className="muted run-bound">
      Showing the first {shown.toLocaleString('en')} of {total.toLocaleString('en')}, {order}.{' '}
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
  open = false,
}: {
  title: string
  tests: RunTest[]
  view: View
  runId: string
  note?: ReactNode
  collapsed?: boolean
  open?: boolean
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
        <details open={open}>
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

const Cluster = ({ cluster, view }: { cluster: FailureCluster; view: View }) => {
  const [first] = cluster.tests
  if (!first) return null
  const { errorMessage } = first.shown
  const setAside = cluster.tests.every((test) => test.shown.setAside === 'shared')
  const title = `${cluster.total.toLocaleString('en')} tests failed with the same error`
  return (
    <div className="run-cluster" role="group" aria-label={title}>
      <h3 className="run-cluster-title">{title}</h3>
      <ErrorText message={errorMessage} />
      {setAside ? <SetAsideNote kind="shared" /> : null}
      <ul className="run-tests">
        {cluster.tests.map((test) => (
          <TestRow
            key={test.testIdentityId}
            test={test}
            view={view}
            saidAlready={{ error: errorHead(errorMessage), setAside }}
          />
        ))}
      </ul>
    </div>
  )
}

const FailedGroup = ({
  clusters,
  total,
  view,
  runId,
  note,
}: {
  clusters: FailureCluster[]
  total: number
  view: View
  runId: string
  note?: ReactNode
}) => {
  if (total === 0) return null
  const shared = clusters.filter((cluster) => cluster.total > 1)
  const alone = clusters.filter((cluster) => cluster.total === 1).flatMap(({ tests }) => tests)
  const shown = clusters.reduce((sum, { tests }) => sum + tests.length, 0)
  return (
    <section className="card run-group" aria-labelledby="run-group-Failed">
      <h2 className="run-group-title" id="run-group-Failed">
        Failed <span className="muted">{total.toLocaleString('en')}</span>
      </h2>
      {note}
      {shared.map((cluster) => (
        <Cluster key={cluster.key} cluster={cluster} view={view} />
      ))}
      {alone.length > 0 ? (
        <div className="run-cluster">
          {shared.length > 0 ? (
            <h3 className="run-cluster-title">Each with an error of its own</h3>
          ) : null}
          <ul className={shared.length > 0 ? 'run-tests' : 'run-tests run-tests-only'}>
            {alone.map((test) => (
              <TestRow key={test.testIdentityId} test={test} view={view} />
            ))}
          </ul>
        </div>
      ) : null}
      <Bound
        shown={shown}
        total={total}
        order={shared.length > 0 ? 'the most common errors first' : undefined}
        runId={runId}
      />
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
  searchParams,
}: {
  params: Promise<{ projectId: string; runId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { projectId, runId } = await params
  const query = await searchParams
  const text = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : ''
  const show = KINDS.find(({ key }) => key === query.show)?.key
  await requireProjectViewer(projectId)

  const run = isId(runId) ? await getRun(prisma, projectId, runId) : null
  if (!run) notFound()

  const tests = groupRunTests(run.executions)
  const verdict = explainVerdict(run, tests)
  const counts = describeCounts(run.counts, tests)
  const missing = missingExecutions(run.counts, tests)
  const found = findTests(tests, text)
  const wanted = (kind: RunTestOutcome): RunTest[] => (show && show !== kind ? [] : found[kind])
  const failedTests = wanted('failed')
  const clusters = firstOfClusters(clusterFailures(failedTests))
  const shown = rendered([
    clusters.flatMap((cluster) => cluster.tests),
    wanted('flaky'),
    wanted('skipped'),
    wanted('passed'),
  ])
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
  const runHref = (over: { show?: string }): string => {
    const next = new URLSearchParams({ ...(text ? { q: text } : {}), ...over }).toString()
    return next ? `${base}/runs/${run.id}?${next}` : `${base}/runs/${run.id}`
  }
  const present = KINDS.filter(({ key }) => tests[key].length > 0)
  const tabs: FilterTab[] = [
    { key: 'all', label: 'All', href: runHref({}) },
    ...present.map(({ key, label }) => ({
      key,
      label,
      count: found[key].length,
      href: runHref({ show: key }),
    })),
  ]
  const nothingFound = present.length > 0 && KINDS.every(({ key }) => wanted(key).length === 0)
  const sharedSetAside = run.executions.filter(
    (execution) => execution.setAside === 'shared',
  ).length

  return (
    <>
      <p className="page-subtitle" style={{ marginBottom: '0.25rem' }}>
        <AppLink href={`${base}/runs`} style={{ color: 'var(--accent)' }}>
          ← Runs
        </AppLink>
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

      <div className="run-verdict" data-tone={verdict.tone}>
        <strong>{verdict.headline}.</strong> {verdict.reason}
      </div>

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

      <div className="run-layout">
        <div className="run-aside">
          {run.counts.total > 0 ? (
            <section className="card run-card" aria-labelledby="run-counts">
              <h2 className="run-group-title" id="run-counts">
                What the counts mean
              </h2>
              <OutcomeBar counts={run.counts} />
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
                Each number counts attempts, as the runs list does, so a test retried twice counts
                three times.
              </p>
            </section>
          ) : null}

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
                <AppLink
                  href={`${base}/runs?branch=${encodeURIComponent(run.branch)}`}
                  className="mono"
                >
                  {run.branch}
                </AppLink>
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
        </div>
        <div className="run-main">
          {present.length > 0 ? (
            <div className="toolbar" data-live="">
              <FilterTabs label="Outcome of the test" tabs={tabs} chosen={show ?? 'all'} />
              <SearchField
                label="Find a test or an error"
                value={text}
                keep={show ? { show } : {}}
              />
            </div>
          ) : null}
          {nothingFound ? (
            <div className="card">
              <div className="empty">
                <p>No test of this run matches.</p>
                <p>
                  <AppLink href={`${base}/runs/${run.id}`} className="link">
                    Show every test
                  </AppLink>
                </p>
              </div>
            </div>
          ) : null}
          <FailedGroup
            clusters={clusters}
            total={failedTests.length}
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
          <Group title="Flaky" tests={wanted('flaky')} view={view} runId={run.id} />
          <Group title="Skipped" tests={wanted('skipped')} view={view} runId={run.id} />
          <Group
            title="Passed"
            tests={wanted('passed')}
            view={view}
            runId={run.id}
            collapsed
            open={show === 'passed' || text !== ''}
          />
        </div>
      </div>
    </>
  )
}
