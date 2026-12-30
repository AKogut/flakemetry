import { getPrismaClient } from '@flakemetry/db'
import { getEffectiveProjectPolicy, getFlakinessCost } from '@flakemetry/queries'

import { AppLink } from '@/components/app-link'
import { ParamsChip } from '@/components/params-chip'
import { TrendChart } from '@/components/trend-chart'
import { WindowTabs } from '@/components/window-tabs'
import { formatDay, formatMoney, formatRate, suiteName } from '@/lib/format'
import { paramLabels } from '@/lib/param-labels'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const WINDOWS = [7, 14, 30]

const hours = (ms: number): string => {
  const minutes = ms / 60_000
  if (ms > 0 && minutes < 1) return '<1 min'
  if (minutes < 60) return `${minutes.toFixed(0)} min`
  return `${(minutes / 60).toFixed(1)} h`
}

export default async function CostPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>
  searchParams: Promise<{ days?: string }>
}) {
  const { projectId } = await params
  const { days: daysParam } = await searchParams
  const { project, isMember } = await requireProjectViewer(projectId)
  const canChangeRates = isMember && (project.role === 'owner' || project.role === 'admin')

  const days = WINDOWS.includes(Number(daysParam)) ? Number(daysParam) : 30

  const { effective } = await getEffectiveProjectPolicy(prisma, projectId)
  const rates = {
    ciMinuteCost: effective.ciMinuteCost.value,
    developerHourCost: effective.developerHourCost.value,
    investigationMinutes: effective.investigationMinutes.value,
  }
  const cost = await getFlakinessCost(prisma, projectId, days, rates)
  const labels = await paramLabels(
    projectId,
    cost.offenders.map((offender) => offender.testIdentityId),
  )

  const base = `/projects/${projectId}`
  const hasData =
    cost.totals.rerunCount > 0 ||
    cost.totals.flakyOccurrences > 0 ||
    cost.avoided.flakyOccurrences > 0

  return (
    <>
      <div className="row-between">
        <div>
          <h1 className="page-title" style={{ marginBottom: 0 }}>
            Cost of flakiness
          </h1>
          <p className="page-subtitle" style={{ marginBottom: 0 }}>
            What re-running unreliable tests spent over the last {days} days.
          </p>
        </div>
        <WindowTabs windows={WINDOWS} days={days} />
      </div>

      {!hasData ? (
        <div className="card empty">
          <p>Nothing to attribute yet.</p>
          <p style={{ fontSize: '0.85rem' }}>
            This page fills in once a test is retried. If your runner is not configured to retry,
            there is no rerun wall-clock to measure and this will stay empty by design.
          </p>
        </div>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="card kpi">
              <div className="muted">Total</div>
              <div className="kpi-value">{formatMoney(cost.totals.totalSpend)}</div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                over {days} days
              </div>
            </div>
            <div className="card kpi">
              <div className="muted">CI time re-running</div>
              <div className="kpi-value">{hours(cost.totals.rerunMs)}</div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                {cost.totals.rerunCount} {cost.totals.rerunCount === 1 ? 'retry' : 'retries'} ·{' '}
                {formatMoney(cost.totals.ciSpend)}
              </div>
            </div>
            <div className="card kpi">
              <div className="muted">Interruptions</div>
              <div className="kpi-value">{cost.totals.flakyOccurrences}</div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                {formatMoney(cost.totals.peopleSpend)} of people&apos;s time
              </div>
            </div>
            <div className="card kpi">
              <div className="muted">Avoided by quarantine</div>
              <div className="kpi-value">{formatMoney(cost.avoided.peopleSpend)}</div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                {cost.avoided.quarantinedTests} test
                {cost.avoided.quarantinedTests === 1 ? '' : 's'} no longer blocking
              </div>
            </div>
          </div>

          <div className="notice-box">
            <strong>How this is worked out.</strong> The retry wall-clock is measured, and counts
            only attempts that followed a failed attempt of the same test. Everything in money is
            that measurement times these rates:{' '}
            <span className="mono">{formatRate(rates.ciMinuteCost)}</span> per CI minute (
            {effective.ciMinuteCost.source}),{' '}
            <span className="mono">{formatRate(rates.developerHourCost)}</span> per developer hour (
            {effective.developerHourCost.source}), and{' '}
            <span className="mono">{rates.investigationMinutes} min</span> assumed per interruption
            ({effective.investigationMinutes.source}).{' '}
            {canChangeRates ? (
              <>
                <AppLink href={`${base}/settings/policy`} style={{ color: 'var(--accent)' }}>
                  Change them in policy
                </AppLink>
                .{' '}
              </>
            ) : null}
            Quarantine credits back only the interruption: a quarantined test still runs, so its CI
            minutes are not saved. From the day after a test was quarantined, its interruptions
            count as avoided and no longer as spent.
          </div>

          {cost.trend.length > 1 ? (
            <div className="card" style={{ marginBottom: '1.25rem' }}>
              <div className="rca-label">Spend per day</div>
              <TrendChart
                points={cost.trend.map((entry) => ({
                  label: formatDay(entry.day),
                  value: entry.spend,
                }))}
                format={formatMoney}
                label="spend per day"
              />
            </div>
          ) : null}

          <div className="card">
            <h2 style={{ fontSize: '1rem', marginBottom: '0.75rem' }}>Where it went</h2>
            <table className="table-stack">
              <thead>
                <tr>
                  <th>Test</th>
                  <th>Suite</th>
                  <th>Retries</th>
                  <th>CI time</th>
                  <th>Interruptions</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody>
                {cost.offenders.map((offender) => (
                  <tr key={offender.testIdentityId}>
                    <td className="name stack-main">
                      <AppLink href={`${base}/tests/${offender.testIdentityId}`}>
                        {offender.title}
                      </AppLink>
                      <ParamsChip label={labels.get(offender.testIdentityId)} />
                      {offender.quarantined ? <span className="muted"> 🔒</span> : null}
                    </td>
                    <td className="muted name stack-main">{suiteName(offender.suite)}</td>
                    <td data-label="Retries">{offender.rerunCount}</td>
                    <td className="muted nowrap" data-label="CI time">
                      {hours(offender.rerunMs)}
                    </td>
                    <td data-label="Interruptions">{offender.flakyOccurrences}</td>
                    <td data-label="Cost">{formatMoney(offender.spend)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}
