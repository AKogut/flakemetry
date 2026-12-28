import type { Outcome, ReportData, ReportTest } from '../data'
import { h } from './dom'
import { formatDuration, formatNumber, OUTCOME_NAMES, placeOf } from './format'
import { chevron, glyph } from './glyphs'
import { isNewProblem } from './history'
import type { Entry, Head } from './view'

const CHUNK = 120
const STRIP_RUNS = 12

export interface ListView {
  element: HTMLElement
  show: (entries: readonly Entry[], folded: ReadonlySet<string>, selected: number | null) => void
  select: (selected: number | null, reveal: boolean) => void
}

export interface ListEvents {
  hrefOf: (index: number) => string
  onPick: (index: number) => void
  onFold: (key: string) => void
}

const tick = (outcome: Outcome | 'absent'): HTMLElement => h('i', { class: `tick-mark ${outcome}` })

const historyStrip = (data: ReportData, test: ReportTest): HTMLElement | null => {
  if (!test.past || data.pastRuns.length === 0) return null
  const from = Math.max(0, data.pastRuns.length - STRIP_RUNS)
  const byRun = new Map(test.past.map((result) => [result.run, result.outcome]))
  const marks = data.pastRuns
    .slice(from)
    .map((_, offset) => tick(byRun.get(from + offset) ?? 'absent'))
  return h('span', { class: 'strip', 'aria-hidden': 'true' }, ...marks, tick(test.outcome))
}

const triesStrip = ({ tries }: ReportTest): HTMLElement | null =>
  tries.length < 2
    ? null
    : h(
        'span',
        { class: 'tries-marks' },
        h('span', { class: 'offscreen' }, `${tries.length} tries: `),
        ...tries.map(({ outcome }) => glyph(outcome, 'small')),
      )

export const createListView = (data: ReportData, events: ListEvents): ListView => {
  const list = h('ul', { class: 'tests', role: 'list' })
  const more = h('div', { class: 'more', 'aria-hidden': 'true' })
  const element = h('div', { class: 'list' }, list, more)
  const longest = Math.max(1, ...data.tests.map(({ durationMs }) => durationMs))

  let entries: readonly Entry[] = []
  let folded: ReadonlySet<string> = new Set()
  let selected: number | null = null
  let rendered = 0
  const links = new Map<number, HTMLAnchorElement>()

  const headOf = ({ key, title, detail, outcome, count }: Head): HTMLElement =>
    h(
      'li',
      { class: `head ${outcome ?? ''} ${detail ? 'cause' : ''}` },
      h(
        'button',
        {
          type: 'button',
          'data-key': key,
          'aria-expanded': String(!folded.has(key)),
          on: { click: () => events.onFold(key) },
        },
        chevron(),
        outcome && detail ? glyph(outcome) : null,
        h(
          'span',
          { class: 'head-text' },
          h('b', {}, title),
          detail ? h('small', {}, detail) : null,
        ),
        detail ? null : h('span', { class: 'count' }, formatNumber(count)),
      ),
    )

  const rowOf = (index: number, inGroup: boolean): HTMLElement => {
    const test = data.tests[index]!
    const { title, outcome, durationMs, label, source, cause } = test
    const isProblem = outcome === 'failed' || outcome === 'flaky'
    const share = h('i', { class: 'share' })
    share.style.width = `${Math.max(2, (durationMs / longest) * 100)}%`
    const link = h(
      'a',
      {
        class: 'row',
        href: events.hrefOf(index),
        on: {
          click: (event: MouseEvent) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
            event.preventDefault()
            events.onPick(index)
          },
        },
      },
      glyph(outcome),
      h(
        'span',
        { class: 'row-text' },
        h(
          'span',
          { class: 'row-title' },
          h('span', { class: 'offscreen' }, `${OUTCOME_NAMES[outcome]}: `),
          h('bdi', {}, title),
          label ? h('span', { class: 'label' }, label) : null,
          isNewProblem(test) ? h('span', { class: 'label new' }, 'new') : null,
        ),
        isProblem && !inGroup && cause !== undefined
          ? h('span', { class: 'row-error' }, data.causes[cause]!)
          : null,
        h('span', { class: 'row-place' }, [source, placeOf(test)].filter(Boolean).join(' · ')),
      ),
      h('span', { class: 'row-marks' }, triesStrip(test), historyStrip(data, test)),
      h('span', { class: 'row-time' }, formatDuration(durationMs), share),
    )
    if (index === selected) link.setAttribute('aria-current', 'true')
    links.set(index, link)
    return h('li', { class: inGroup ? 'in-group' : undefined }, link)
  }

  const renderUntil = (count: number): void => {
    const next = entries.slice(rendered, Math.max(count, rendered))
    list.append(
      ...next.map((entry) =>
        entry.kind === 'head' ? headOf(entry) : rowOf(entry.index, entry.inGroup),
      ),
    )
    rendered += next.length
    more.hidden = rendered >= entries.length
  }

  new IntersectionObserver(
    (seen) => {
      if (seen.some(({ isIntersecting }) => isIntersecting)) renderUntil(rendered + CHUNK)
    },
    { rootMargin: '800px' },
  ).observe(more)

  const select = (next: number | null, reveal: boolean): void => {
    if (selected !== null) links.get(selected)?.removeAttribute('aria-current')
    selected = next
    if (next === null) return
    const at = entries.findIndex((entry) => entry.kind === 'test' && entry.index === next)
    if (at >= rendered) renderUntil(at + CHUNK)
    const link = links.get(next)
    link?.setAttribute('aria-current', 'true')
    if (reveal) link?.scrollIntoView({ block: 'nearest' })
  }

  return {
    element,
    select,
    show: (nextEntries, nextFolded, nextSelected) => {
      entries = nextEntries
      folded = nextFolded
      selected = nextSelected
      rendered = 0
      links.clear()
      list.replaceChildren()
      if (entries.length === 0) {
        list.append(h('li', { class: 'nothing' }, 'No test matches. Clear the search or a filter.'))
      }
      renderUntil(CHUNK)
    },
  }
}
