import type { RunCounts as Counts } from '@flakemetry/contracts'

const KINDS = [
  { key: 'passed', tone: 'count-pass' },
  { key: 'failed', tone: 'count-fail' },
  { key: 'flaky', tone: 'count-flaky' },
  { key: 'skipped', tone: 'count-skip' },
] as const

export const RunCounts = ({ counts }: { counts: Counts }) => (
  <span className="counts">
    {KINDS.map(({ key, tone }) => (
      <span
        key={key}
        className={counts[key] === 0 ? undefined : tone}
        data-none={counts[key] === 0}
        title={key}
      >
        {counts[key].toLocaleString('en')}
        <span className="visually-hidden"> {key} </span>
      </span>
    ))}
  </span>
)
