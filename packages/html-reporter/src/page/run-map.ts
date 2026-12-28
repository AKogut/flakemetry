import type { ReportData } from '../data'

export interface Bar {
  test: number
  tryIndex: number
  lane: number
  startMs: number
  endMs: number
}

export interface RunMap {
  bars: Bar[]
  lanes: number
  durationMs: number
  isMeasured: boolean
}

export const MAX_LANES = 12

export const layOut = ({ tests, run }: ReportData): RunMap => {
  const isMeasured =
    tests.length > 0 &&
    tests.every(({ tries }) => tries.every(({ startMs }) => startMs !== undefined)) &&
    new Set(tests.flatMap(({ tries }) => tries.map(({ startMs }) => startMs))).size > 1
  let clock = 0
  const pieces = tests.flatMap(({ tries }, test) =>
    tries.flatMap(({ outcome, startMs, durationMs }, tryIndex) => {
      if (outcome === 'skipped') return []
      const start = isMeasured ? startMs! : clock
      clock += durationMs
      return [{ test, tryIndex, startMs: start, endMs: start + durationMs }]
    }),
  )
  pieces.sort((a, b) => a.startMs - b.startMs)

  const free: number[] = []
  const bars = pieces.map((piece): Bar => {
    let lane = free.findIndex((until) => until <= piece.startMs)
    if (lane === -1) lane = free.length < MAX_LANES ? free.length : free.indexOf(Math.min(...free))
    free[lane] = Math.max(free[lane] ?? 0, piece.endMs)
    return { ...piece, lane }
  })
  const last = bars.reduce((end, { endMs }) => Math.max(end, endMs), 0)
  return {
    bars,
    lanes: free.length,
    durationMs: Math.max(1, isMeasured ? Math.max(run.durationMs, last) : last),
    isMeasured,
  }
}

export const barAt = (map: RunMap, lane: number, timeMs: number, slackMs: number): Bar | null => {
  let nearest: Bar | null = null
  let distance = slackMs
  for (const bar of map.bars) {
    if (bar.lane !== lane) continue
    const away = Math.max(bar.startMs - timeMs, timeMs - bar.endMs, 0)
    if (away > distance) continue
    if (nearest && away === distance && away > 0) continue
    nearest = bar
    distance = away
  }
  return nearest
}
