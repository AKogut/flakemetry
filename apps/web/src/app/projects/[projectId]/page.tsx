import { getPrismaClient } from '@flakemetry/db'
import {
  flakyBoard,
  getDailyTrend,
  getEffectiveProjectPolicy,
  getProjectHealthKpis,
  getTestLeaderboards,
  listRuns,
  recentOutcomes,
} from '@flakemetry/queries'
import type { ReactNode } from 'react'

import { AppLink } from '@/components/app-link'
import { OutcomeBar } from '@/components/outcome-bar'
import { ParamsChip } from '@/components/params-chip'
import { RunCounts } from '@/components/run-counts'
import { RunStrip } from '@/components/run-strip'
import { ScoreBadge } from '@/components/score'
import { type RankedTest, TestRanking } from '@/components/test-ranking'
import { TrendChart } from '@/components/trend-chart'
import {
  formatDay,
  formatPercent,
  formatRunDuration,
  formatTestDuration,
  formatWhen,
  runStatusDot,
} from '@/lib/format'
import { paramLabels } from '@/lib/param-labels'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const RUNS_SHOWN = 30
const TESTS_SHOWN = 6
const DAYS = 14

const Figure = ({
  label,
  value,
  children,
}: {
  label: string
  value: string
  children: ReactNode
}) => (
  <div className="card kpi">
    <div className="rca-label">{label}</div>
    <div className="kpi-value">{value}</div>
    <div className="kpi-trend">{children}</div>
  </div>
)

export default async function OverviewPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  await requireProjectViewer(projectId)

  const [{ items: runs }, kpis, daily, board, leaderboards, policy] = await Promise.all([
    listRuns(prisma, projectId, { limit: RUNS_SHOWN }),
    getProjectHealthKpis(prisma, projectId, DAYS),
    getDailyTrend(prisma, projectId, DAYS),
    flakyBoard(prisma, projectId, {
      limit: TESTS_SHOWN,
      minScore: 0,
      includeQuarantined: true,
      withSignalOnly: true,
    }),
    getTestLeaderboards(prisma, projectId, DAYS, TESTS_SHOWN),
    getEffectiveProjectPolicy(prisma, projectId),
  ])

  const base = `/projects/${projectId}`
  const latest = runs[0]
  if (!latest) {
    return (
      <>
        <h1 className="page-title">Overview</h1>
        <p className="page-subtitle">How the suite is doing, and what to look at first.</p>
        <div className="card">
          <div className="empty">
            <p>No runs yet.</p>
            <p>
              Add the reporter to your Playwright config and set{' '}
              <span className="mono">FLAKEMETRY_TOKEN</span> in CI to start ingesting.
            </p>
          </div>
        </div>
      </>
    )
  }

  const listed = [...board.items, ...leaderboards.mostFailing].map((test) => test.testIdentityId)
  const [labels, outcomes] = await Promise.all([
    paramLabels(projectId, listed),
    recentOutcomes(prisma, projectId, [...new Set(listed)]),
  ])
  const bar = policy.effective.flakyThreshold.value

  const rankedOf = (test: {
    testIdentityId: string
    title: string
    suite: string
    filePath: string
  }): Omit<RankedTest, 'figure' | 'note'> => ({
    id: test.testIdentityId,
    href: `${base}/tests/${test.testIdentityId}`,
    title: test.title,
    label: labels.get(test.testIdentityId),
    suite: test.suite,
    filePath: test.filePath,
    outcomes: outcomes.get(test.testIdentityId) ?? [],
  })
  const points = (value: (point: (typeof daily)[number]) => number | null) =>
    daily.map((point) => ({ label: formatDay(new Date(point.day)), value: value(point) }))

  return (
    <>
      <h1 className="page-title">Overview</h1>
      <p className="page-subtitle">How the suite is doing, and what to look at first.</p>

      <section className="card latest-run" aria-labelledby="latest-run">
        <div className="latest-run-facts">
          <h2 className="card-title" id="latest-run">
            Latest run
          </h2>
          <AppLink href={`${base}/runs/${latest.id}`} className="latest-run-status">
            <span className={`dot ${runStatusDot(latest.status)}`} />
            {latest.status}
          </AppLink>
          <p className="latest-run-where">
            <span className="mono">{latest.commitSha.slice(0, 7)}</span> on{' '}
            <span className="mono">{latest.branch}</span>
            <ParamsChip label={latest.variant} />
          </p>
          <p className="muted latest-run-where">
            {formatWhen(latest.startedAt)} UTC, {latest.durationEstimated ? '~' : ''}
            {formatRunDuration(latest.durationMs)}
          </p>
          {latest.counts.total > 0 ? (
            <div className="latest-run-counts">
              <OutcomeBar counts={latest.counts} />
              <RunCounts counts={latest.counts} />
            </div>
          ) : (
            <p className="muted latest-run-where">no tests ran</p>
          )}
        </div>
        <div className="latest-run-strip">
          <div className="card-head">
            <h2 className="card-title">Recent runs</h2>
            <AppLink href={`${base}/runs`} className="link">
              All runs
            </AppLink>
          </div>
          <RunStrip runs={runs} slots={RUNS_SHOWN} runHref={(id) => `${base}/runs/${id}`} />
        </div>
      </section>

      <div className="trend-grid">
        <Figure label={`Pass rate, ${DAYS} days`} value={formatPercent(kpis.passRate)}>
          <TrendChart
            points={points((point) => point.passRate)}
            format={formatPercent}
            max={1}
            tone="var(--pass)"
            label="pass rate per day"
          />
        </Figure>
        <Figure label={`Flaky rate, ${DAYS} days`} value={formatPercent(kpis.flakyRate)}>
          <TrendChart
            points={points((point) => point.flakyRate)}
            format={formatPercent}
            max={Math.max(0.02, ...daily.map((point) => point.flakyRate ?? 0))}
            tone="var(--flaky)"
            label="flaky rate per day"
            flatMessage="No test needed a retry to pass."
          />
        </Figure>
        <Figure
          label={`Average test duration, ${DAYS} days`}
          value={formatTestDuration(kpis.avgDurationMs)}
        >
          <TrendChart
            points={points((point) => point.avgDurationMs)}
            format={formatTestDuration}
            label="average test duration per day"
          />
        </Figure>
      </div>

      <div className="board-grid">
        <TestRanking
          title="Flakiest tests"
          note="The highest flaky scores, with the last tries of each test."
          more={{ href: `${base}/flaky`, label: 'Flaky board' }}
          empty="No test has flaked."
          tests={board.items.map((test) => ({
            ...rankedOf(test),
            figure: <ScoreBadge score={test.score} threshold={bar} />,
          }))}
        />
        <TestRanking
          title="Most failing tests"
          note={`Runs of the last ${DAYS} days that failed on the first attempt.`}
          more={{ href: `${base}/suite-health`, label: 'Suite health' }}
          empty="No test failed a first attempt."
          tests={leaderboards.mostFailing.map((test) => ({
            ...rankedOf(test),
            figure: formatPercent(test.failRate),
            note: `${test.failedRuns} of ${test.runs}`,
          }))}
        />
      </div>
    </>
  )
}
