import type { Outcome, ReportData, ReportTest } from '../data'
import { OUTCOME_NAMES, OUTCOMES } from './format'

export type Order = 'problems' | 'file' | 'slowest' | 'unstable' | 'name'

export interface View {
  query: string
  outcomes: readonly Outcome[]
  order: Order
  test: string | null
  tryNumber: number | null
}

export interface Head {
  kind: 'head'
  key: string
  title: string
  detail?: string
  outcome?: Outcome
  count: number
}

export interface Row {
  kind: 'test'
  index: number
  inGroup: boolean
  error?: string
}

export type Entry = Head | Row

export const ORDERS: readonly Order[] = ['problems', 'file', 'slowest', 'unstable', 'name']

export const EMPTY_VIEW: View = {
  query: '',
  outcomes: [],
  order: 'problems',
  test: null,
  tryNumber: null,
}

export const parseView = (hash: string): View => {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const shown = (params.get('show') ?? '').split(',')
  const tryNumber = Number(params.get('try'))
  return {
    query: params.get('q') ?? '',
    outcomes: OUTCOMES.filter((outcome) => shown.includes(outcome)),
    order: ORDERS.find((order) => order === params.get('order')) ?? EMPTY_VIEW.order,
    test: params.get('test') || null,
    tryNumber: Number.isInteger(tryNumber) && tryNumber > 0 ? tryNumber : null,
  }
}

export const formatView = (view: View): string => {
  const params = new URLSearchParams()
  if (view.query) params.set('q', view.query)
  if (view.outcomes.length > 0) params.set('show', view.outcomes.join(','))
  if (view.order !== EMPTY_VIEW.order) params.set('order', view.order)
  if (view.test) params.set('test', view.test)
  if (view.test && view.tryNumber) params.set('try', String(view.tryNumber))
  return `#${params.toString().replaceAll('%2C', ',')}`
}

export const isNarrowed = ({ query, outcomes }: View): boolean =>
  query.trim() !== '' || outcomes.length > 0

const errorOf = ({ causes }: ReportData, { cause, error }: ReportTest): string | undefined =>
  error ?? (cause === undefined ? undefined : causes[cause])

export const searchTexts = (data: ReportData): string[] =>
  data.tests.map((test) => {
    const { title, suite, file, label, source, tries } = test
    const errors = [errorOf(data, test), ...tries.map(({ error }) => error?.headline)]
    return [title, suite, file, label, source, ...errors].filter(Boolean).join('\n').toLowerCase()
  })

const troubles = ({ outcome, past = [] }: ReportTest): number =>
  [outcome, ...past.map((result) => result.outcome)].filter(
    (each) => each === 'failed' || each === 'flaky',
  ).length

const comparers: Record<Order, ((a: ReportTest, b: ReportTest) => number) | null> = {
  problems: null,
  file: null,
  slowest: (a, b) => b.durationMs - a.durationMs,
  unstable: (a, b) => troubles(b) - troubles(a),
  name: (a, b) => a.title.localeCompare(b.title, 'en', { numeric: true }),
}

export const selectTests = (
  { tests }: ReportData,
  texts: readonly string[],
  { query, outcomes, order }: View,
): number[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = tests.flatMap((test, index) =>
    (outcomes.length === 0 || outcomes.includes(test.outcome)) &&
    words.every((word) => texts[index]!.includes(word))
      ? [index]
      : [],
  )
  const compare = comparers[order]
  if (compare) return found.sort((a, b) => compare(tests[a]!, tests[b]!) || a - b)
  const rank = (index: number): number => OUTCOMES.indexOf(tests[index]!.outcome)
  return found.sort((a, b) => rank(a) - rank(b) || a - b)
}

const rows = (data: ReportData, indexes: readonly number[], groupError?: string): Row[] =>
  indexes.map((index) => {
    const error = errorOf(data, data.tests[index]!)
    return {
      kind: 'test',
      index,
      inGroup: groupError !== undefined,
      ...(error === undefined || error === groupError ? {} : { error }),
    }
  })

const groupedBy = <K>(
  indexes: readonly number[],
  keyOf: (index: number) => K,
): Map<K, number[]> => {
  const groups = new Map<K, number[]>()
  for (const index of indexes) {
    const key = keyOf(index)
    const group = groups.get(key)
    if (group) group.push(index)
    else groups.set(key, [index])
  }
  return groups
}

const groupOf = (data: ReportData, cause: number, group: readonly number[]): Entry[] => {
  const [first = '', ...others] = group.map((index) => errorOf(data, data.tests[index]!) ?? '')
  const isOneError = others.every((error) => error === first)
  return [
    {
      kind: 'head',
      key: `cause-${cause}`,
      title: first,
      detail: `${group.length} tests failed with ${isOneError ? 'this error' : 'errors like this one'}`,
      outcome: 'failed',
      count: group.length,
    },
    ...rows(data, group, first),
  ]
}

const byProblem = (data: ReportData, selected: readonly number[]): Entry[] =>
  OUTCOMES.flatMap((outcome): Entry[] => {
    const { tests } = data
    const own = selected.filter((index) => tests[index]!.outcome === outcome)
    if (own.length === 0) return []
    const head: Head = {
      kind: 'head',
      key: outcome,
      title: OUTCOME_NAMES[outcome],
      outcome,
      count: own.length,
    }
    if (outcome !== 'failed') return [head, ...rows(data, own)]

    const shared = [...groupedBy(own, (index) => tests[index]!.cause)]
      .filter(([cause, group]) => cause !== undefined && group.length > 1)
      .sort(([, a], [, b]) => b.length - a.length)
    const inShared = new Set(shared.flatMap(([, group]) => group))
    return [
      ...(shared.length > 0 ? [] : [head]),
      ...shared.flatMap(([cause, group]) => groupOf(data, cause!, group)),
      ...(shared.length > 0 && own.length > inShared.size
        ? [{ ...head, title: 'Failed on their own', count: own.length - inShared.size }]
        : []),
      ...rows(
        data,
        own.filter((index) => !inShared.has(index)),
      ),
    ]
  })

export const listEntries = (
  data: ReportData,
  selected: readonly number[],
  order: Order,
): Entry[] => {
  if (order === 'problems') return byProblem(data, selected)
  if (order !== 'file') return rows(data, selected)
  return [...groupedBy(selected, (index) => data.tests[index]!.file)].flatMap(
    ([file, indexes]): Entry[] => [
      { kind: 'head', key: `file-${file}`, title: file, count: indexes.length },
      ...rows(data, indexes),
    ],
  )
}

export const whyEmpty = ({ tests }: ReportData): string =>
  tests.length === 0
    ? 'There are no tests in this report.'
    : 'No test matches. Clear the search or a filter.'

export const longestTest = ({ tests }: ReportData): number =>
  tests.reduce((longest, { durationMs }) => Math.max(longest, durationMs), 1)

export const inChunks = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

export const withoutFolded = (entries: readonly Entry[], folded: ReadonlySet<string>): Entry[] => {
  let isFolded = false
  return entries.filter((entry) => {
    if (entry.kind === 'head') {
      isFolded = folded.has(entry.key)
      return true
    }
    return !isFolded
  })
}
