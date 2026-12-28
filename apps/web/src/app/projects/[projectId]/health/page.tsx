import { getPrismaClient } from '@flakemetry/db'
import {
  getEffectiveProjectPolicy,
  getTeamHealthLeaderboard,
  getTestHealthMetrics,
} from '@flakemetry/queries'

import { AppLink } from '@/components/app-link'
import { TrendChart } from '@/components/trend-chart'
import { WindowTabs } from '@/components/window-tabs'
import { formatDay, formatPercent } from '@/lib/format'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const WINDOWS = [30, 60, 90]

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const duration = (ms: number | null): string => {
  if (ms === null) return '—'
  if (ms >= DAY_MS) return `${(ms / DAY_MS).toFixed(1)}d`
  if (ms >= HOUR_MS) return `${(ms / HOUR_MS).toFixed(1)}h`
  return `${Math.max(1, Math.round(ms / 60000))}m`
}

const testCount = (count: number): string => `${count} ${count === 1 ? 'test' : 'tests'}`

const barSummary = (aboveBar: number, highestScore: number | null, bar: number): string => {
  if (aboveBar > 0) return `${testCount(aboveBar)} ${aboveBar === 1 ? 'is' : 'are'} above it`
  if (highestScore === null) return 'no test is above it'
  if (highestScore >= bar) return 'no test with enough runs is above it'
  return `the highest score here is ${highestScore.toFixed(2)}, so no test is above it`
}

export default async function TestHealthPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>
  searchParams: Promise<{ days?: string; owner?: string }>
}) {
  const { projectId } = await params
  const { days: daysParam, owner: ownerParam } = await searchParams
  await requireProjectViewer(projectId)

  const days = WINDOWS.includes(Number(daysParam)) ? Number(daysParam) : 90

  const teams = await getTeamHealthLeaderboard(prisma, projectId, days)
  const owner = ownerParam && teams.some((team) => team.owner === ownerParam) ? ownerParam : null
  const [metrics, policy] = await Promise.all([
    getTestHealthMetrics(prisma, projectId, days, owner),
    getEffectiveProjectPolicy(prisma, projectId),
  ])
  const bar = policy.effective.flakyThreshold.value
  const scopeQuery = owner ? `&owner=${encodeURIComponent(owner)}` : ''

  const totalIntroduced = metrics.weekly.reduce((sum, week) => sum + week.introduced, 0)
  const totalResolved = metrics.weekly.reduce((sum, week) => sum + week.resolved, 0)
  const net = totalIntroduced - totalResolved
  const byWeek = (count: (week: (typeof metrics.weekly)[number]) => number) =>
    metrics.weekly.map((week) => ({
      label: `week of ${formatDay(week.weekStart)}`,
      value: count(week),
    }))
  const crossedBar = totalIntroduced > 0 || totalResolved > 0
  const hasHistory =
    crossedBar || metrics.quarantine.currentBacklog > 0 || metrics.reliabilityTrend.length > 0

  return (
    <>
      <div className="row-between">
        <div>
          <h1 className="page-title" style={{ marginBottom: 0 }}>
            Test health
          </h1>
          <p className="page-subtitle" style={{ marginBottom: 0 }}>
            Is flakiness improving or degrading? Tests that passed on a retry and tests that crossed
            the quarantine bar over the last {days} days
            {owner ? (
              <>
                {' '}
                for <span className="mono">{owner}</span>
              </>
            ) : null}
            .
          </p>
        </div>
        <WindowTabs windows={WINDOWS} days={days} query={scopeQuery} />
      </div>

      {teams.length > 0 ? (
        <div className="filters" style={{ marginBottom: '1rem' }}>
          <AppLink
            href={`?days=${days}`}
            className="filter-tab"
            data-active={owner === null}
            aria-current={owner === null ? 'page' : undefined}
          >
            All teams
          </AppLink>
          {teams.map((team) => (
            <AppLink
              key={team.owner}
              href={`?days=${days}&owner=${encodeURIComponent(team.owner)}`}
              className="filter-tab"
              data-active={team.owner === owner}
              aria-current={team.owner === owner ? 'page' : undefined}
            >
              {team.owner}
            </AppLink>
          ))}
        </div>
      ) : null}

      {!hasHistory ? (
        <div className="card">
          <div className="empty">
            Not enough history yet. Health metrics appear once tests have run.
          </div>
        </div>
      ) : (
        <>
          <p className="muted" style={{ fontSize: '0.85rem', marginBottom: '1rem' }}>
            {metrics.passedOnRetry === 0
              ? 'No test failed and then passed on a retry in this window.'
              : `${testCount(metrics.passedOnRetry)} failed and then passed on a retry in this window.`}{' '}
            The quarantine bar is a flaky score of {bar.toFixed(2)}, where a test becomes a
            candidate for quarantine:{' '}
            {barSummary(metrics.mttr.openCount, metrics.highestScore, bar)}. The{' '}
            <AppLink href={`/projects/${projectId}/flaky`}>flaky board</AppLink> ranks every test.
          </p>

          <div className="kpi-grid">
            <div className="card kpi">
              <div className="rca-label">Passed on a retry</div>
              <div className="kpi-value">{metrics.passedOnRetry}</div>
            </div>
            <div className="card kpi">
              <div className="rca-label">Above the quarantine bar</div>
              <div className="kpi-value">{metrics.mttr.openCount}</div>
            </div>
            <div className="card kpi">
              <div className="rca-label">Median time above the bar</div>
              <div className="kpi-value">{duration(metrics.mttr.medianMs)}</div>
            </div>
            <div className="card kpi">
              <div className="rca-label">Mean time above the bar</div>
              <div className="kpi-value">{duration(metrics.mttr.meanMs)}</div>
            </div>
            <div className="card kpi">
              <div className="rca-label">Quarantine backlog</div>
              <div className="kpi-value">{metrics.quarantine.currentBacklog}</div>
            </div>
          </div>

          <div className="card">
            <div className="row-between" style={{ marginBottom: '0.6rem' }}>
              <div className="rca-label">Flakiness per week</div>
              <div className="mono muted" style={{ fontSize: '0.78rem' }}>
                {totalIntroduced} crossed the bar · {totalResolved} back under ·{' '}
                <span style={{ color: net > 0 ? 'var(--fail)' : 'var(--pass)' }}>
                  net {net > 0 ? '+' : ''}
                  {net}
                </span>
              </div>
            </div>
            <div className="trend-grid" style={{ marginBottom: 0 }}>
              <div>
                <div className="rca-label" style={{ marginBottom: '0.5rem' }}>
                  Passed on a retry
                </div>
                <TrendChart
                  points={byWeek((week) => week.passedOnRetry)}
                  tone="var(--flaky)"
                  label="tests that passed on a retry per week"
                  flatMessage="No test passed on a retry in this window."
                />
              </div>
              <div>
                <div className="rca-label" style={{ marginBottom: '0.5rem' }}>
                  Crossed the bar
                </div>
                <TrendChart
                  points={byWeek((week) => week.introduced)}
                  tone="var(--flaky)"
                  label="tests that crossed the quarantine bar per week"
                  flatMessage="No test crossed the quarantine bar in this window."
                />
              </div>
              {crossedBar ? (
                <div>
                  <div className="rca-label" style={{ marginBottom: '0.5rem' }}>
                    Back under the bar
                  </div>
                  <TrendChart
                    points={byWeek((week) => week.resolved)}
                    tone="var(--pass)"
                    label="tests that came back under the quarantine bar per week"
                  />
                </div>
              ) : null}
            </div>
          </div>

          <div className="trend-grid">
            <div className="card">
              <div className="rca-label" style={{ marginBottom: '0.5rem' }}>
                Pass rate over time
              </div>
              <TrendChart
                points={metrics.reliabilityTrend.map((point) => ({
                  label: formatDay(new Date(point.day)),
                  value: point.passRate,
                }))}
                format={formatPercent}
                max={1}
                tone="var(--pass)"
                label="pass rate per day"
              />
            </div>
            <div className="card">
              <div className="rca-label" style={{ marginBottom: '0.5rem' }}>
                Quarantine backlog over time
              </div>
              <TrendChart
                points={metrics.quarantine.trend.map((point) => ({
                  label: formatDay(new Date(point.day)),
                  value: point.count,
                }))}
                tone="var(--flaky)"
                label="quarantined test count per day"
                flatMessage="No test was quarantined in this window."
              />
            </div>
          </div>

          {owner === null && teams.length > 0 ? (
            <div className="card">
              <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
                Flaky backlog by team
              </div>
              <p className="muted" style={{ fontSize: '0.8rem', marginBottom: '0.6rem' }}>
                Owners come from CODEOWNERS. A positive net means more of that team's tests crossed
                the quarantine bar than came back under it in this window.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Team</th>
                    <th style={{ textAlign: 'right' }}>Above the bar</th>
                    <th style={{ textAlign: 'right' }}>Quarantined</th>
                    <th style={{ textAlign: 'right' }}>Crossed the bar</th>
                    <th style={{ textAlign: 'right' }}>Back under</th>
                    <th style={{ textAlign: 'right' }}>Net</th>
                  </tr>
                </thead>
                <tbody>
                  {teams.map((team) => (
                    <tr key={team.owner}>
                      <td className="mono name">
                        <AppLink href={`?days=${days}&owner=${encodeURIComponent(team.owner)}`}>
                          {team.owner}
                        </AppLink>
                      </td>
                      <td style={{ textAlign: 'right', color: 'var(--flaky)' }}>
                        {team.currentlyFlaky}
                      </td>
                      <td style={{ textAlign: 'right' }} className="muted">
                        {team.quarantined}
                      </td>
                      <td style={{ textAlign: 'right' }}>{team.introduced}</td>
                      <td style={{ textAlign: 'right', color: 'var(--pass)' }}>{team.resolved}</td>
                      <td
                        style={{
                          textAlign: 'right',
                          fontWeight: 600,
                          color: team.net > 0 ? 'var(--fail)' : undefined,
                        }}
                      >
                        {team.net > 0 ? '+' : ''}
                        {team.net}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {metrics.weekly.length > 0 ? (
            <div className="card">
              <div className="rca-label" style={{ marginBottom: '0.6rem' }}>
                Weekly breakdown
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Week of</th>
                    <th style={{ textAlign: 'right' }}>Passed on a retry</th>
                    <th style={{ textAlign: 'right' }}>Crossed the bar</th>
                    <th style={{ textAlign: 'right' }}>Back under</th>
                    <th style={{ textAlign: 'right' }}>Net</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.weekly.map((week) => {
                    const weekNet = week.introduced - week.resolved
                    return (
                      <tr key={week.weekStart.toISOString()}>
                        <td className="mono nowrap">{formatDay(week.weekStart)}</td>
                        <td style={{ textAlign: 'right' }}>{week.passedOnRetry}</td>
                        <td style={{ textAlign: 'right', color: 'var(--flaky)' }}>
                          {week.introduced}
                        </td>
                        <td style={{ textAlign: 'right', color: 'var(--pass)' }}>
                          {week.resolved}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            fontWeight: 600,
                            color: weekNet > 0 ? 'var(--fail)' : undefined,
                          }}
                        >
                          {weekNet > 0 ? '+' : ''}
                          {weekNet}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </>
  )
}
