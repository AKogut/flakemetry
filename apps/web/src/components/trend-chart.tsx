import { type Column, Columns } from './columns'

const MIN_SLOTS = 14

export interface TrendPoint {
  label: string
  value: number | null
}

const rangeOf = (values: number[], format: (value: number) => string): string => {
  const low = format(Math.min(...values))
  const high = format(Math.max(...values))
  return low === high ? `always ${low}` : `${low} to ${high}`
}

export const TrendChart = ({
  points,
  label,
  format = (value) => value.toLocaleString('en'),
  tone = 'var(--accent)',
  max,
  flatMessage,
}: {
  points: TrendPoint[]
  label: string
  format?: (value: number) => string
  tone?: string
  max?: number
  flatMessage?: string
}) => {
  const present = points.flatMap(({ value }) => (value === null ? [] : [value]))
  if (flatMessage && present.every((value) => value === 0)) {
    return <div className="muted">{flatMessage}</div>
  }
  if (present.length === 0) return <div className="muted">No data yet.</div>

  const ceiling = max ?? Math.max(...present, 1)
  const columns: Column[] = points.map(({ label: when, value }, index) => ({
    key: `${index}`,
    value: value === null ? 'No data' : format(value),
    detail: when,
    height: value === null ? null : Math.min(1, value / ceiling),
    tone,
  }))
  const latest = columns.at(-1)!

  return (
    <Columns
      label={label}
      columns={columns}
      slots={Math.max(points.length, MIN_SLOTS)}
      summary={
        <>
          <strong>{latest.value}</strong>
          <span>
            {latest.detail}, {rangeOf(present, format)}
          </span>
        </>
      }
    />
  )
}
