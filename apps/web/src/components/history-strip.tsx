import type { TestStatus } from '@flakemetry/contracts'
import { errorHeadline } from '@flakemetry/core'

import { formatExecutionDuration, formatWhen } from '@/lib/format'
import type { Try } from '@/lib/test-history'

import { type Column, Columns } from './columns'
import { OUTCOME_WORD, OutcomeStrip } from './outcome-strip'

const LEGEND: TestStatus[] = ['pass', 'fail', 'flaky', 'skip']

export const HistoryStrip = ({
  history,
  slots,
  chosen,
  tryHref,
}: {
  history: readonly Try[]
  slots: number
  chosen: string | undefined
  tryHref: (executionId: string) => string
}) => {
  if (history.length === 0) return <div className="muted">No history yet.</div>

  const timed = history.filter((point) => point.durationKnown && point.status !== 'skip')
  const longest = Math.max(1, ...timed.map((point) => point.durationMs))
  const columns: Column[] = history.map((point) => {
    const headline =
      point.status === 'fail' && point.errorMessage ? errorHeadline(point.errorMessage) : null
    return {
      key: point.executionId,
      value: OUTCOME_WORD[point.status],
      detail: [
        ...(timed.includes(point) ? [formatExecutionDuration(point)] : []),
        `attempt #${point.attempt}`,
        `${point.commitSha.slice(0, 7)} on ${point.branch}`,
        formatWhen(point.startedAt),
      ].join(', '),
      note: headline?.slice(0, 200),
      height: timed.includes(point) ? point.durationMs / longest : null,
      outcome: point.status,
      current: point.executionId === chosen,
      href: tryHref(point.executionId),
    }
  })
  const words = LEGEND.flatMap((status) => {
    const count = history.filter((point) => point.status === status).length
    return count > 0 ? [`${count} ${OUTCOME_WORD[status]}`] : []
  })

  return (
    <>
      <Columns
        label={
          history.length === 1
            ? 'Last execution'
            : `Last ${history.length} executions, oldest first`
        }
        columns={columns}
        slots={slots}
        lines={2}
        summary={
          <>
            <strong>{words[0]}</strong>
            <span>{words.slice(1).join(', ')}</span>
          </>
        }
      />
      <ul className="legend">
        {LEGEND.map((status) => (
          <li key={status}>
            <span aria-hidden="true">
              <OutcomeStrip outcomes={[status]} slots={1} />
            </span>
            {OUTCOME_WORD[status]}
          </li>
        ))}
        {timed.length > 0 ? (
          <li>
            below: duration, up to{' '}
            {formatExecutionDuration({ status: 'pass', durationMs: longest, durationKnown: true })}
          </li>
        ) : null}
      </ul>
    </>
  )
}
