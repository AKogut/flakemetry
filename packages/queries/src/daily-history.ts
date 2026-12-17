export interface DayStats {
  total: number
  passed: number
  failed: number
  flaky: number
  skipped: number
  durationSamples: number
  durationMs: number
  firstAttemptRuns: number
  firstAttemptFailedRuns: number
  rerunCount: number
  rerunMs: number
}

export type DailyHistory = ReadonlyMap<string, DayStats>

export const NO_STATS: DayStats = {
  total: 0,
  passed: 0,
  failed: 0,
  flaky: 0,
  skipped: 0,
  durationSamples: 0,
  durationMs: 0,
  firstAttemptRuns: 0,
  firstAttemptFailedRuns: 0,
  rerunCount: 0,
  rerunMs: 0,
}

const combine = (
  left: DayStats,
  right: DayStats,
  operation: (a: number, b: number) => number,
): DayStats => {
  const combined = { ...NO_STATS }
  for (const name of Object.keys(combined) as (keyof DayStats)[]) {
    combined[name] = operation(left[name], right[name])
  }
  return combined
}

const add = (...stats: DayStats[]): DayStats =>
  stats.reduce((sum, next) => combine(sum, next, (a, b) => a + b), NO_STATS)

const subtract = (from: DayStats, share: DayStats): DayStats => {
  const rest = combine(from, share, (a, b) => Math.max(0, a - b))
  return rest.durationSamples > 0 ? rest : { ...rest, durationMs: 0 }
}

const on = (history: DailyHistory, day: string): DayStats => history.get(day) ?? NO_STATS

const daysOf = (...histories: DailyHistory[]): string[] => [
  ...new Set(histories.flatMap((history) => [...history.keys()])),
]

const accountFor = (executions: DayStats, row: DayStats): boolean =>
  executions.total >= row.total && executions.durationSamples >= row.durationSamples

const COUNTS = ['total', 'passed', 'failed', 'flaky', 'skipped', 'durationSamples'] as const

const countTheSame = (left: DayStats, right: DayStats): boolean =>
  COUNTS.every((name) => left[name] === right[name])

const keepFirstAttempts = (rest: DayStats, known: readonly DayStats[]): DayStats => {
  const ran = rest.total - rest.skipped
  const atLeast = (name: 'firstAttemptRuns' | 'firstAttemptFailedRuns'): number =>
    Math.min(ran, Math.max(rest[name], ...known.map((stats) => stats[name])))
  const firstAttemptFailedRuns = atLeast('firstAttemptFailedRuns')
  return {
    ...rest,
    firstAttemptFailedRuns,
    firstAttemptRuns: Math.max(firstAttemptFailedRuns, atLeast('firstAttemptRuns')),
  }
}

interface ChangedDay {
  row: DayStats
  shown: DayStats
  gained?: DayStats
  lost?: DayStats
  known?: DayStats
}

const settleDay = ({
  row,
  shown,
  gained = NO_STATS,
  lost = NO_STATS,
  known = NO_STATS,
}: ChangedDay): DayStats =>
  accountFor(subtract(add(shown, lost), gained), row)
    ? shown
    : keepFirstAttempts(subtract(add(row, gained), lost), [shown, known])

export const moveHistory = (
  rows: DailyHistory,
  shown: DailyHistory,
  gained: readonly DailyHistory[],
  lost: readonly DailyHistory[],
): DailyHistory => {
  const sumOn = (histories: readonly DailyHistory[], day: string): DayStats =>
    add(...histories.map((history) => on(history, day)))
  return new Map(
    daysOf(...gained, ...lost).map((day) => [
      day,
      settleDay({
        row: on(rows, day),
        shown: on(shown, day),
        gained: sumOn(gained, day),
        lost: sumOn(lost, day),
      }),
    ]),
  )
}

export interface HistoriesBeforeMerge {
  source: DailyHistory
  target: DailyHistory
}

export const mergeHistories = (
  before: HistoriesBeforeMerge,
  moved: DailyHistory,
  shown: DailyHistory,
): DailyHistory =>
  new Map(
    daysOf(before.source, moved).map((day) => {
      const source = on(before.source, day)
      const target = on(before.target, day)
      const gained = on(moved, day)
      return [
        day,
        accountFor(gained, source)
          ? settleDay({ row: target, shown: on(shown, day), gained })
          : add(target, source),
      ]
    }),
  )

export interface UndoneMerge {
  before: HistoriesBeforeMerge
  rows: DailyHistory
  shown: DailyHistory
  restoredShown: DailyHistory
  merged: DailyHistory
  arrived: DailyHistory
}

export const undoMergedHistories = (
  undone: UndoneMerge,
): { target: DailyHistory; restored: DailyHistory } => {
  const target = new Map<string, DayStats>()
  const restored = new Map<string, DayStats>()
  for (const day of daysOf(undone.before.source, undone.merged, undone.arrived)) {
    const source = on(undone.before.source, day)
    const known = on(undone.before.target, day)
    const merged = on(undone.merged, day)
    const arrived = on(undone.arrived, day)
    const row = on(undone.rows, day)
    const isAsMerged = arrived.total === 0 && countTheSame(row, add(source, known))
    const isShown = accountFor(merged, source)
    const lost = add(isShown ? merged : source, arrived)
    target.set(
      day,
      isAsMerged ? known : settleDay({ row, shown: on(undone.shown, day), lost, known }),
    )
    restored.set(day, isAsMerged ? source : isShown ? on(undone.restoredShown, day) : lost)
  }
  return { target, restored }
}
