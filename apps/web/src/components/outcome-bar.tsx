import type { RunCounts } from '@flakemetry/contracts'

const PARTS = [
  { key: 'passed', tone: 'var(--pass)' },
  { key: 'flaky', tone: 'var(--flaky)' },
  { key: 'failed', tone: 'var(--fail)' },
  { key: 'skipped', tone: 'var(--border-strong)' },
] as const

export const OutcomeBar = ({ counts }: { counts: RunCounts }) =>
  counts.total === 0 ? null : (
    <span className="outcome-bar" aria-hidden="true">
      {PARTS.filter(({ key }) => counts[key] > 0).map(({ key, tone }) => (
        <span key={key} style={{ flexGrow: counts[key], background: tone }} />
      ))}
    </span>
  )
