import type { RunListItem } from '@flakemetry/contracts'

import { formatRunDuration, formatWhen } from '@/lib/format'

import { type Column, Columns } from './columns'

const RUN_TONE: Record<RunListItem['status'], string> = {
  passed: 'var(--pass)',
  failed: 'var(--fail)',
  running: 'var(--accent)',
  canceled: 'var(--skip)',
}

const durationOf = (run: RunListItem): string =>
  `${run.durationEstimated ? '~' : ''}${formatRunDuration(run.durationMs)}`

export const RunStrip = ({
  runs,
  slots,
  runHref,
}: {
  runs: readonly RunListItem[]
  slots: number
  runHref: (id: string) => string
}) => {
  const longest = Math.max(1, ...runs.map((run) => run.durationMs ?? 0))
  const failed = runs.filter((run) => run.status === 'failed').length
  const columns: Column[] = [...runs].reverse().map((run) => ({
    key: run.id,
    value: run.status,
    detail: [
      durationOf(run),
      `${run.commitSha.slice(0, 7)} on ${run.branch}`,
      ...(run.variant ? [run.variant] : []),
      formatWhen(run.startedAt),
    ].join(', '),
    height: (run.durationMs ?? 0) / longest,
    tone: RUN_TONE[run.status],
    marked: run.status === 'failed',
    href: runHref(run.id),
  }))

  return (
    <Columns
      label={`Last ${runs.length} runs, oldest first`}
      columns={columns}
      slots={slots}
      summary={
        <>
          <strong>{failed === 0 ? 'No failed run' : `${failed} of ${runs.length} failed`}</strong>
          <span>the higher the bar, the longer the run</span>
        </>
      }
    />
  )
}
