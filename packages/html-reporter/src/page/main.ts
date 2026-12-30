import './page.css'

import type { Outcome, ReportData } from '../data'
import { defaultTry, detailView, overviewView } from './detail-view'
import { h } from './dom'
import { formatDate, formatDuration, formatNumber, OUTCOME_NAMES, OUTCOMES, plural } from './format'
import { brandMark, glyph } from './glyphs'
import { createListView } from './list-view'
import { createMapView } from './map-view'
import {
  formatView,
  isNarrowed,
  listEntries,
  type Order,
  parseView,
  searchTexts,
  selectTests,
  type View,
  withoutFolded,
} from './view'

const THEME_KEY = 'flakemetry-report-theme'
const WIDE = '(min-width: 1000px)'

const ORDER_NAMES: Record<Order, string> = {
  problems: 'Problems first',
  file: 'By file',
  slowest: 'Slowest first',
  unstable: 'Least stable first',
  name: 'By name',
}

const KEYS: readonly [string, string][] = [
  ['/', 'Search'],
  ['j or ↓', 'Next test'],
  ['k or ↑', 'Previous test'],
  ['] and [', 'Next and previous try'],
  ['t', 'Change the theme'],
  ['Esc', 'Clear the search, or close the test'],
  ['?', 'This list'],
]

const headline = ({ counts, run, tests }: ReportData): string => {
  const { failed, flaky, passed, skipped } = counts
  if (failed > 0) return `${plural(failed, 'test')} failed`
  if (run.failedOutsideTests) return 'The run did not pass, though no test failed'
  if (run.missingInputs > 0) return 'Some results are missing'
  if (tests.length === 0) return 'No tests ran'
  if (flaky > 0) return `Passed, with ${plural(flaky, 'flaky test')}`
  if (passed === 0) return `${plural(skipped, 'test')} skipped`
  return `${skipped > 0 ? '' : passed > 1 ? 'All ' : ''}${plural(passed, 'test')} passed`
}

const readTheme = (): string | null => {
  try {
    return localStorage.getItem(THEME_KEY)
  } catch {
    return null
  }
}

const keepTheme = (theme: string): void => {
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    return
  }
}

const start = (data: ReportData): void => {
  const root = document.documentElement
  const saved = readTheme()
  if (saved === 'light' || saved === 'dark') root.dataset.theme = saved

  const texts = searchTexts(data)
  const indexes = new Map(data.tests.map(({ id }, index) => [id, index]))
  const wide = matchMedia(WIDE)
  const hasProblems = data.counts.failed + data.counts.flaky > 0
  const folded = new Set<string>(hasProblems ? ['passed', 'skipped'] : [])
  let view = parseView(location.hash)
  let shown: number[] = []
  let order: number[] = []

  const chosen = (): number | null => {
    const asked = view.test === null ? undefined : indexes.get(view.test)
    if (asked !== undefined) return asked
    return wide.matches && hasProblems ? (order[0] ?? null) : null
  }

  const change = (next: Partial<View>, reveal = false): void => {
    const listStays = !('query' in next || 'outcomes' in next || 'order' in next)
    view = { ...view, ...next }
    history.replaceState(null, '', formatView(view))
    if (listStays) {
      list.select(chosen(), reveal)
      showDetail()
    } else update()
  }

  const pick = (index: number, tryNumber: number | null = null): void => {
    change({ test: data.tests[index]!.id, tryNumber }, true)
    if (wide.matches) return
    detail.scrollTop = 0
    detail.querySelector<HTMLElement>('#test-title')?.focus({ preventScroll: true })
  }

  const close = (): void => {
    const was = view.test === null ? undefined : indexes.get(view.test)
    change({ test: null, tryNumber: null })
    if (was !== undefined) {
      list.element.querySelector<HTMLElement>(`a[href="${CSS.escape(hrefOf(was))}"]`)?.focus()
    }
  }

  const hrefOf = (index: number): string =>
    formatView({ ...view, test: data.tests[index]!.id, tryNumber: null })

  const list = createListView(data, {
    hrefOf,
    onPick: (index) => pick(index),
    onFold: (key) => {
      if (folded.has(key)) folded.delete(key)
      else folded.add(key)
      update()
      for (const button of list.element.querySelectorAll<HTMLElement>('.head button')) {
        if (button.dataset.key === key) button.focus()
      }
    },
  })
  const map = createMapView(data, (index, tryIndex) => pick(index, tryIndex + 1))
  const detail = h('div', { class: 'detail' })

  const showDetail = (): void => {
    const index = chosen()
    document.body.classList.toggle('reading', view.test !== null && index !== null)
    const shownTest =
      index === null
        ? overviewView(data, hrefOf)
        : detailView(data, index, view.tryNumber, {
            onTry: (tryNumber) => {
              change({ test: data.tests[index]!.id, tryNumber })
              detail.querySelector<HTMLElement>(`#try-${tryNumber}`)?.focus()
            },
            onClose: close,
            linkOf: (of, tryNumber) =>
              location.href.replace(/#.*$/, '') +
              formatView({ ...view, test: data.tests[of]!.id, tryNumber }),
          })
    detail.replaceChildren(shownTest ?? '')
    map?.draw(new Set(shown), index)
  }

  const search = h('input', {
    type: 'search',
    class: 'search',
    placeholder: 'Search tests, files and errors',
    'aria-label': 'Search tests, files and errors',
    'aria-keyshortcuts': '/',
    autocomplete: 'off',
    spellcheck: 'false',
    on: { input: () => change({ query: search.value }) },
  })
  const orders = (Object.keys(ORDER_NAMES) as Order[]).filter(
    (name) => name !== 'unstable' || data.pastRuns.length > 0,
  )
  const orderSelect = h(
    'select',
    {
      class: 'order',
      'aria-label': 'Order',
      on: { change: () => change({ order: orderSelect.value as Order }) },
    },
    ...orders.map((name) => h('option', { value: name }, ORDER_NAMES[name])),
  )
  const found = h('p', { class: 'found', role: 'status' })

  const filters = new Map<Outcome, HTMLButtonElement>()
  for (const outcome of OUTCOMES) {
    const count = data.counts[outcome]
    if (count === 0) continue
    const toggle = (): void => {
      const { outcomes } = view
      change({
        outcomes: outcomes.includes(outcome)
          ? outcomes.filter((each) => each !== outcome)
          : OUTCOMES.filter((each) => each === outcome || outcomes.includes(each)),
      })
    }
    filters.set(
      outcome,
      h(
        'button',
        { type: 'button', class: `filter ${outcome}`, on: { click: toggle } },
        glyph(outcome),
        h('b', {}, formatNumber(count)),
        ` ${OUTCOME_NAMES[outcome].toLowerCase()}`,
      ),
    )
  }

  const update = (): void => {
    shown = selectTests(data, texts, view)
    const entries = listEntries(data, shown, view.order)
    order = entries.flatMap((entry) => (entry.kind === 'test' ? [entry.index] : []))
    const narrowed = isNarrowed(view)
    const applied = new Set([...folded].filter((key) => !narrowed || !(key in data.counts)))
    list.show(withoutFolded(entries, applied), applied, chosen())
    for (const [outcome, button] of filters) {
      button.setAttribute('aria-pressed', String(view.outcomes.includes(outcome)))
    }
    if (search.value !== view.query) search.value = view.query
    orderSelect.value = orders.includes(view.order) ? view.order : 'problems'
    found.textContent = narrowed
      ? `${formatNumber(shown.length)} of ${plural(data.tests.length, 'test')}`
      : ''
    showDetail()
  }

  const move = (by: number): void => {
    if (order.length === 0) return
    const current = chosen()
    const at = current === null ? -1 : order.indexOf(current)
    const next = at === -1 ? (by > 0 ? 0 : order.length - 1) : at + by
    if (next < 0 || next >= order.length) return
    const index = order[next]!
    const { outcome } = data.tests[index]!
    if (view.order === 'problems' && folded.delete(outcome)) update()
    pick(index)
  }

  const moveTry = (by: number): void => {
    const index = chosen()
    if (index === null) return
    const test = data.tests[index]!
    const next = (view.tryNumber ?? defaultTry(test)) + by
    if (next < 1 || next > test.tries.length) return
    change({ test: test.id, tryNumber: next })
  }

  const changeTheme = (): void => {
    const isDark =
      root.dataset.theme === undefined
        ? matchMedia('(prefers-color-scheme: dark)').matches
        : root.dataset.theme === 'dark'
    root.dataset.theme = isDark ? 'light' : 'dark'
    keepTheme(root.dataset.theme)
    map?.draw(new Set(shown), chosen())
  }

  const help = h(
    'dialog',
    { class: 'help', 'aria-labelledby': 'help-title' },
    h('h2', { id: 'help-title' }, 'Keys'),
    h(
      'dl',
      {},
      ...KEYS.flatMap(([key, use]) => [h('dt', {}, h('kbd', {}, key)), h('dd', {}, use)]),
    ),
    h('form', { method: 'dialog' }, h('button', { class: 'button' }, 'Close')),
  )

  const { run } = data
  const facts = [
    run.branch,
    run.commit?.slice(0, 7),
    run.prNumber ? `PR ${run.prNumber}` : null,
    run.startedAt ? formatDate(run.startedAt) : null,
    `took ${formatDuration(run.durationMs)}`,
    run.files > 1 ? `${run.files} result files` : null,
    data.pastRuns.length > 0 ? `history of ${plural(data.pastRuns.length, 'earlier run')}` : null,
  ].filter((fact): fact is string => Boolean(fact))
  const verdict: Outcome = !run.passed ? 'failed' : data.counts.flaky > 0 ? 'flaky' : 'passed'

  document.title = `${headline(data)} · ${data.title}`
  document
    .querySelector('#app')!
    .replaceChildren(
      h(
        'header',
        { class: 'top' },
        h(
          'div',
          { class: 'bar-line' },
          h('span', { class: 'brand' }, brandMark(), h('span', {}, data.title)),
          h(
            'nav',
            { 'aria-label': 'Links and settings' },
            ...data.links
              .filter(({ url }) => /^https?:\/\//i.test(url))
              .map(({ label, url }) =>
                h('a', { class: 'button', href: url, target: '_blank', rel: 'noreferrer' }, label),
              ),
            h('button', { type: 'button', class: 'button', on: { click: changeTheme } }, 'Theme'),
            h(
              'button',
              { type: 'button', class: 'button keys', on: { click: () => help.showModal() } },
              'Keys',
            ),
          ),
        ),
        h(
          'div',
          { class: 'summary' },
          h('h1', { class: verdict }, glyph(verdict), headline(data)),
          h(
            'div',
            { class: 'filters', role: 'group', 'aria-label': 'Filter by result' },
            ...filters.values(),
          ),
        ),
        h(
          'ul',
          { class: 'facts', role: 'list' },
          ...facts.map((fact) => h('li', {}, h('bdi', {}, fact))),
        ),
        data.notices.length > 0
          ? h(
              'ul',
              { class: 'notices', role: 'list' },
              ...data.notices.map((text) => h('li', {}, text)),
            )
          : null,
        map?.element,
      ),
      h(
        'main',
        { class: 'work' },
        h(
          'section',
          { class: 'tests-side', 'aria-label': 'Tests' },
          h('div', { class: 'tools' }, search, orderSelect, found),
          list.element,
        ),
        detail,
      ),
      help,
    )

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || help.open) return
    const target = event.target as HTMLElement
    if (event.key === 'Escape') {
      if (document.activeElement === search && search.value) change({ query: '' })
      else if (document.activeElement === search) search.blur()
      else if (view.test !== null) close()
      return
    }
    if (target.matches('input, select, textarea, video')) return
    if (target.matches('[role="tab"]') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault()
      moveTry(event.key === 'ArrowRight' ? 1 : -1)
      detail.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
      return
    }
    const actions: Record<string, () => void> = {
      '/': () => search.focus(),
      j: () => move(1),
      k: () => move(-1),
      ArrowDown: () => move(1),
      ArrowUp: () => move(-1),
      ']': () => moveTry(1),
      '[': () => moveTry(-1),
      t: changeTheme,
      '?': () => help.showModal(),
    }
    const isScrolling =
      event.key.startsWith('Arrow') && target.closest('.detail, pre, .step') !== null
    const action = Object.hasOwn(actions, event.key) ? actions[event.key] : undefined
    if (!action || isScrolling) return
    event.preventDefault()
    action()
  })
  window.addEventListener('hashchange', () => {
    view = parseView(location.hash)
    update()
  })
  wide.addEventListener('change', update)
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', showDetail)
  update()
}

start(JSON.parse(document.querySelector('#data')!.textContent!) as ReportData)
