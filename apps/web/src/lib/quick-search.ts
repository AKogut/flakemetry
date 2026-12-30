import type { SearchResult } from '@flakemetry/queries'

import { formatWhen, suiteName, testLocation } from './format'

export interface FoundItem {
  key: string
  title: string
  detail: string
  variant?: string | null
  href: string
}

export interface FoundGroup {
  label: string
  items: FoundItem[]
}

export type SearchAnswer = {
  [K in keyof SearchResult]: (SearchResult[K][number] extends { startedAt: Date }
    ? Omit<SearchResult[K][number], 'startedAt'> & { startedAt: string }
    : SearchResult[K][number])[]
}

export interface Destination {
  label: string
  href: string
}

export const pagesNamed = (pages: readonly Destination[], text: string): FoundItem[] => {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  return pages
    .filter(({ label }) => words.every((word) => label.toLowerCase().includes(word)))
    .map(({ label, href }) => ({ key: `page-${href}`, title: label, detail: '', href }))
}

const RUN_STATUS: Record<string, string> = { canceled: 'canceled', running: 'still running' }

export const foundGroups = (
  project: string,
  pages: readonly FoundItem[],
  answer: SearchAnswer | null,
): FoundGroup[] =>
  [
    {
      label: 'Tests',
      items: (answer?.tests ?? []).map((test) => ({
        key: `test-${test.id}`,
        title: test.title,
        detail: testLocation(test.suite, test.filePath) || suiteName(test.suite),
        variant: test.variant,
        href: `${project}/tests/${test.id}`,
      })),
    },
    {
      label: 'Runs',
      items: (answer?.runs ?? []).map((run) => ({
        key: `run-${run.id}`,
        title: `${run.commitSha.slice(0, 7)} on ${run.branch}`,
        detail: `${RUN_STATUS[run.status] ?? run.status}, ${formatWhen(new Date(run.startedAt))} UTC`,
        href: `${project}/runs/${run.id}`,
      })),
    },
    { label: 'Pages', items: [...pages] },
  ].filter(({ items }) => items.length > 0)

export const nextOption = (key: string, place: number, count: number): number | null => {
  if (count === 0) return null
  if (key === 'ArrowDown') return (place + 1) % count
  if (key === 'ArrowUp') return (place - 1 + count) % count
  return null
}

export const opensSearch = (
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>,
  typing: boolean,
): boolean => {
  if (event.altKey) return false
  if (event.metaKey || event.ctrlKey) return event.key.toLowerCase() === 'k'
  return event.key === '/' && !typing
}
