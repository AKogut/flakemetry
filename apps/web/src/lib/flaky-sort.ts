import type { FlakyBoardResult } from '@flakemetry/contracts'

type FlakyBoardItem = FlakyBoardResult['items'][number]

export const SORTS = {
  score: { label: 'Score', valueOf: (item: FlakyBoardItem) => item.score },
  test: { label: 'Test', valueOf: (item: FlakyBoardItem) => item.title },
  flips: { label: 'Flip rate', valueOf: (item: FlakyBoardItem) => item.flipRate },
  rerun: { label: 'Pass on rerun', valueOf: (item: FlakyBoardItem) => item.passOnRerunRate },
  last: {
    label: 'Last flaked (UTC)',
    valueOf: (item: FlakyBoardItem) => item.lastFlakedAt?.getTime() ?? 0,
  },
} as const

export type SortKey = keyof typeof SORTS

export interface Sort {
  key: SortKey
  ascending: boolean
}

const isSortKey = (value: string): value is SortKey => Object.hasOwn(SORTS, value)

const startsAscending = (key: SortKey): boolean => key === 'test'

export const parseSort = (value: unknown): Sort => {
  const text = typeof value === 'string' ? value : ''
  const reversed = text.startsWith('-')
  const key = reversed ? text.slice(1) : text
  return isSortKey(key)
    ? { key, ascending: startsAscending(key) !== reversed }
    : { key: 'score', ascending: false }
}

export const nextSort = (key: SortKey, now: Sort): string | undefined => {
  const next = now.key === key && now.ascending === startsAscending(key) ? `-${key}` : key
  return next === 'score' ? undefined : next
}

const NATURAL_ORDER = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

export const sortBoard = (items: readonly FlakyBoardItem[], sort: Sort): FlakyBoardItem[] => {
  const { valueOf } = SORTS[sort.key]
  const direction = sort.ascending ? 1 : -1
  return [...items].sort((a, b) => {
    const [one, other] = [valueOf(a), valueOf(b)]
    const order =
      typeof one === 'string' || typeof other === 'string'
        ? NATURAL_ORDER.compare(String(one), String(other))
        : one - other
    return order * direction
  })
}

export const findOnBoard = (items: readonly FlakyBoardItem[], text: string): FlakyBoardItem[] => {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((item) => {
    const searched = [item.title, item.suite, item.filePath, item.variant ?? '', ...item.owners]
      .join('\n')
      .toLowerCase()
    return words.every((word) => searched.includes(word))
  })
}
