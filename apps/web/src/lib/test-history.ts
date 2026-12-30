import type { TestDetail } from '@flakemetry/contracts'

import { groupBySameError } from './same-error'

export type Try = TestDetail['history'][number]

export interface TestError {
  key: string
  message: string | null
  tries: Try[]
  latest: Try
}

const WITHOUT_MESSAGE = 'no message'

export const errorsOf = (history: readonly Try[]): TestError[] =>
  [
    ...groupBySameError(
      history.filter((point) => point.status === 'fail'),
      (point) => point.errorMessage,
      () => WITHOUT_MESSAGE,
    ),
  ]
    .flatMap(([key, tries]) => {
      const latest = tries.at(-1)
      return latest ? [{ key, tries, latest, message: latest.errorMessage }] : []
    })
    .sort(
      (a, b) =>
        b.tries.length - a.tries.length ||
        b.latest.startedAt.getTime() - a.latest.startedAt.getTime(),
    )

export interface FailureNeighbours {
  earlier: Try | null
  later: Try | null
  place: number
  total: number
}

export const neighboursOf = (history: readonly Try[], chosen: Try): FailureNeighbours => {
  const at = history.indexOf(chosen)
  const failed = (point: Try): boolean => point.status === 'fail'
  const before = history.slice(0, at).filter(failed)
  const after = history.slice(at + 1).filter(failed)
  return {
    earlier: before.at(-1) ?? null,
    later: after[0] ?? null,
    place: failed(chosen) ? before.length + 1 : 0,
    total: history.filter(failed).length,
  }
}
