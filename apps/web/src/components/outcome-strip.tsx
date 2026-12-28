import type { TestStatus } from '@flakemetry/contracts'

const CELL = 5
const STEP = 7
const HEIGHT = 20

const shapeOf: Record<TestStatus, (x: number) => string> = {
  pass: (x) => `M${x} 12h${CELL}v8h-${CELL}z`,
  fail: (x) => `M${x} 0h${CELL}v20h-${CELL}z`,
  flaky: (x) => `M${x} 0h${CELL}v9h-${CELL}zM${x} 12h${CELL}v8h-${CELL}z`,
  skip: (x) => `M${x} 17h${CELL}v3h-${CELL}z`,
}

const STATUS_ORDER: TestStatus[] = ['pass', 'fail', 'flaky', 'skip']

export const OUTCOME_WORD: Record<TestStatus, string> = {
  pass: 'passed',
  fail: 'failed',
  flaky: 'passed on a retry',
  skip: 'skipped',
}

export const describeOutcomes = (outcomes: readonly TestStatus[]): string => {
  const counts = STATUS_ORDER.map((status) => ({
    status,
    count: outcomes.filter((outcome) => outcome === status).length,
  }))
  const parts = counts
    .filter(({ count }) => count > 0)
    .map(({ status, count }) => `${count} ${OUTCOME_WORD[status]}`)
  return `Last ${outcomes.length === 1 ? 'try' : `${outcomes.length} tries`}, oldest first: ${parts.join(', ')}`
}

export const OutcomeStrip = ({
  outcomes,
  slots,
}: {
  outcomes: readonly TestStatus[]
  slots: number
}) => {
  if (outcomes.length === 0) return <span className="muted">—</span>
  const width = Math.max(slots, outcomes.length) * STEP - (STEP - CELL)
  const first = Math.max(0, slots - outcomes.length)
  return (
    <svg
      className="outcomes"
      width={width}
      height={HEIGHT}
      viewBox={`0 0 ${width} ${HEIGHT}`}
      role="img"
      aria-label={describeOutcomes(outcomes)}
    >
      {STATUS_ORDER.map((status) => {
        const path = outcomes
          .map((outcome, index) =>
            outcome === status ? shapeOf[status]((first + index) * STEP) : '',
          )
          .join('')
        return path ? <path key={status} className={status} d={path} /> : null
      })}
    </svg>
  )
}
