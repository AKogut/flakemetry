import type { Prisma } from '@flakemetry/db'

import {
  type DailyHistory,
  type DayStats,
  type HistoriesBeforeMerge,
  NO_STATS,
} from './daily-history'

export interface TrackerIssuesBeforeMerge {
  source: string | null
  target: string | null
}

export interface UndoRecord {
  history: HistoriesBeforeMerge
  trackerIssues: TrackerIssuesBeforeMerge
}

type RecordedDay = [day: string, ...counts: number[]]

interface StoredUndoRecord {
  columns: ['day', ...(keyof DayStats)[]]
  source: RecordedDay[]
  target: RecordedDay[]
  trackerIssues: TrackerIssuesBeforeMerge
}

const STATS = Object.keys(NO_STATS) as (keyof DayStats)[]

const toRecordedDays = (history: DailyHistory): RecordedDay[] =>
  [...history].map(([day, stats]) => [day, ...STATS.map((name) => stats[name])])

export const toUndoRecord = ({ history, trackerIssues }: UndoRecord): Prisma.InputJsonObject => {
  const stored: StoredUndoRecord = {
    columns: ['day', ...STATS],
    source: toRecordedDays(history.source),
    target: toRecordedDays(history.target),
    trackerIssues,
  }
  return stored as unknown as Prisma.InputJsonObject
}

export const parseUndoRecord = (value: Prisma.JsonValue): UndoRecord | null => {
  if (value === null) return null
  const { columns, source, target, trackerIssues } = value as unknown as StoredUndoRecord
  const [, ...recorded] = columns
  const toHistory = (days: readonly RecordedDay[]): DailyHistory =>
    new Map(
      days.map(([day, ...counts]) => [
        day,
        {
          ...NO_STATS,
          ...Object.fromEntries(recorded.map((name, index) => [name, counts[index]])),
        },
      ]),
    )
  return { history: { source: toHistory(source), target: toHistory(target) }, trackerIssues }
}
