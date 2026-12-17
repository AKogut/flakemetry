import type { Prisma } from '@flakemetry/db'

import {
  type DailyHistory,
  type DayStats,
  type HistoriesBeforeMerge,
  NO_STATS,
} from './daily-history'
import type { SignalBeforeMerge } from './plugins'
import type { QuarantinesBeforeMerge, QuarantineWrite } from './quarantine'

export interface TrackerIssuesBeforeMerge {
  source: string | null
  target: string | null
}

export interface UndoRecord {
  history: HistoriesBeforeMerge
  trackerIssues: TrackerIssuesBeforeMerge
  quarantine: QuarantinesBeforeMerge | null
  pluginSignals: readonly SignalBeforeMerge[]
  marksOfNestedMergesKept: boolean
}

type RecordedDay = [day: string, ...counts: number[]]

type RecordedQuarantine = Omit<QuarantineWrite, 'quarantineOverrideAt'> & {
  quarantineOverrideAt: string | null
}

type RecordedSignal = Omit<SignalBeforeMerge, 'createdAt' | 'updatedAt'> & {
  createdAt: string
  updatedAt: string
}

interface StoredUndoRecord {
  columns: ['day', ...(keyof DayStats)[]]
  source: RecordedDay[]
  target: RecordedDay[]
  trackerIssues: TrackerIssuesBeforeMerge
  quarantine?: { source: RecordedQuarantine; target: RecordedQuarantine | null }
  pluginSignals?: RecordedSignal[]
  marksOfNestedMergesKept?: true
}

const STATS = Object.keys(NO_STATS) as (keyof DayStats)[]

const toRecordedDays = (history: DailyHistory): RecordedDay[] =>
  [...history].map(([day, stats]) => [day, ...STATS.map((name) => stats[name])])

const toRecordedQuarantine = (state: QuarantineWrite): RecordedQuarantine => ({
  ...state,
  quarantineOverrideAt: state.quarantineOverrideAt?.toISOString() ?? null,
})

const parseQuarantine = (recorded: RecordedQuarantine): QuarantineWrite => ({
  ...recorded,
  quarantineOverrideAt: recorded.quarantineOverrideAt
    ? new Date(recorded.quarantineOverrideAt)
    : null,
})

export interface StateBeforeMerge {
  history: HistoriesBeforeMerge
  trackerIssues: TrackerIssuesBeforeMerge
  quarantine: QuarantinesBeforeMerge
  pluginSignals: readonly SignalBeforeMerge[]
}

export const toUndoRecord = ({
  history,
  trackerIssues,
  quarantine,
  pluginSignals,
}: StateBeforeMerge): Prisma.InputJsonObject => {
  const stored: StoredUndoRecord = {
    columns: ['day', ...STATS],
    source: toRecordedDays(history.source),
    target: toRecordedDays(history.target),
    trackerIssues,
    quarantine: {
      source: toRecordedQuarantine(quarantine.source),
      target: quarantine.target && toRecordedQuarantine(quarantine.target),
    },
    pluginSignals: pluginSignals.map((signal) => ({
      ...signal,
      createdAt: signal.createdAt.toISOString(),
      updatedAt: signal.updatedAt.toISOString(),
    })),
    marksOfNestedMergesKept: true,
  }
  return stored as unknown as Prisma.InputJsonObject
}

export const parseUndoRecord = (value: Prisma.JsonValue): UndoRecord | null => {
  if (value === null) return null
  const { columns, source, target, trackerIssues, quarantine, pluginSignals, ...stored } =
    value as unknown as StoredUndoRecord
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
  return {
    history: { source: toHistory(source), target: toHistory(target) },
    trackerIssues,
    quarantine: quarantine
      ? {
          source: parseQuarantine(quarantine.source),
          target: quarantine.target && parseQuarantine(quarantine.target),
        }
      : null,
    pluginSignals: (pluginSignals ?? []).map((signal) => ({
      ...signal,
      createdAt: new Date(signal.createdAt),
      updatedAt: new Date(signal.updatedAt),
    })),
    marksOfNestedMergesKept: stored.marksOfNestedMergesKept ?? false,
  }
}
