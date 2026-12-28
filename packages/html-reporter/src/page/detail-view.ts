import type {
  Outcome,
  ReportArtifact,
  ReportData,
  ReportError,
  ReportTest,
  ReportTry,
} from '../data'
import { copyText, h } from './dom'
import { formatDate, formatDuration, OUTCOME_NAMES, placeOf, plural } from './format'
import { glyph } from './glyphs'
import { historyText } from './history'
import { stepsView } from './steps-view'

const FRAME = /^\s*(?:at |File "|❯ )/
const LIBRARY_FRAME = /node_modules|node:|<anonymous>\)?$|site-packages/

const copyButton = (label: string, text: () => string): HTMLElement => {
  const button = h('button', { type: 'button', class: 'button' }, label)
  button.addEventListener('click', async () => {
    button.textContent = (await copyText(text())) ? 'Copied' : 'Could not copy'
    setTimeout(() => (button.textContent = label), 1500)
  })
  return button
}

const lineClass = (line: string): string | undefined => {
  if (/^(?:-(?!-)|\s*Expected\b)/.test(line)) return 'expected'
  if (/^(?:\+(?!\+)|\s*Received\b)/.test(line)) return 'received'
  return undefined
}

const lines = (text: string, classOf: (line: string) => string | undefined): HTMLElement[] =>
  text.split('\n').map((line) => h('span', { class: classOf(line) }, `${line}\n`))

const errorView = ({ type, headline, message, stack }: ReportError): HTMLElement => {
  const rest = message.startsWith(headline) ? message.slice(headline.length).trim() : message
  const own = stack?.split('\n').find((line) => FRAME.test(line) && !LIBRARY_FRAME.test(line))
  return h(
    'section',
    { class: 'block error' },
    h(
      'div',
      { class: 'error-head' },
      h('h3', {}, type && !headline.startsWith(type) ? `${type}: ${headline}` : headline),
      copyButton('Copy error', () => [message || headline, stack].filter(Boolean).join('\n')),
    ),
    rest ? h('pre', { class: 'message', tabindex: 0 }, ...lines(rest, lineClass)) : null,
    stack
      ? h(
          'details',
          { class: 'stack' },
          h('summary', {}, 'Stack', own ? h('code', {}, own.trim().replace(/^at /, '')) : null),
          h(
            'pre',
            { tabindex: 0 },
            ...lines(stack, (line) => (LIBRARY_FRAME.test(line) ? 'library' : undefined)),
          ),
        )
      : null,
  )
}

const artifactView = ({ name, contentType, href, missing }: ReportArtifact): HTMLElement => {
  if (!href) {
    return h('li', { class: 'file' }, h('b', {}, name), h('small', {}, `Not here: ${missing}`))
  }
  const open = { href, target: '_blank', rel: 'noreferrer' }
  if (contentType.startsWith('image/')) {
    return h(
      'li',
      { class: 'picture' },
      h('a', open, h('img', { src: href, alt: '', loading: 'lazy' }), h('span', {}, name)),
    )
  }
  if (contentType.startsWith('video/')) {
    return h(
      'li',
      { class: 'picture' },
      h('video', { src: href, controls: true, preload: 'metadata', 'aria-label': name }),
      h('a', open, name),
    )
  }
  const isTrace = contentType === 'application/zip' && /trace/i.test(name)
  return h(
    'li',
    { class: 'file' },
    h('a', { ...open, download: isTrace ? '' : undefined }, name),
    isTrace ? h('code', {}, `npx playwright show-trace ${href}`) : h('small', {}, contentType),
  )
}

const isSameError = (a?: ReportError, b?: ReportError): boolean =>
  a !== undefined && b !== undefined && a.headline === b.headline && a.message === b.message

const failedTries = ({ tries }: ReportTest): ReportTry[] =>
  tries.filter(({ outcome }) => outcome === 'failed')

const verdictOf = (test: ReportTest): string => {
  const { outcome, tries } = test
  const failures = failedTries(test)
  const total = tries.length
  if (outcome === 'skipped') return 'Skipped'
  if (outcome === 'passed') return 'Passed on the first try'
  const differ = failures.some(({ error }) => !isSameError(error, failures[0]!.error))
  const errors =
    failures.length < 2
      ? ''
      : differ
        ? ', with different errors'
        : ', each time with the same error'
  if (outcome === 'flaky') {
    return failures.length === 0
      ? 'Passed, and the runner marked it flaky'
      : tries.at(-1)?.outcome === 'failed'
        ? 'Failed, and a later try of its file did not repeat it'
        : `Passed on try ${total} after ${plural(failures.length, 'failure')}${errors}`
  }
  return total === 1 ? 'Failed on its only try' : `Failed on all ${total} tries${errors}`
}

const historyView = (data: ReportData, test: ReportTest): HTMLElement | null => {
  const texts = historyText(data, test)
  if (texts.length === 0) return null
  if (!test.past) {
    return h('section', { class: 'block' }, h('h3', {}, 'History'), h('p', {}, ...texts))
  }

  const byRun = new Map(test.past.map((result) => [result.run, result]))
  const readout = h('p', { class: 'history-readout', 'aria-hidden': 'true' })
  const cell = (outcome: Outcome | null, description: string, extra?: string): HTMLElement => {
    const show = (): void => readout.replaceChildren(description, extra ? h('q', {}, extra) : '')
    return h(
      'li',
      {},
      h(
        'button',
        {
          type: 'button',
          class: `cell ${outcome ?? 'absent'}`,
          'aria-label': [description, extra].filter(Boolean).join(' '),
          on: { click: show, focus: show, mouseenter: show },
        },
        outcome ? glyph(outcome) : null,
      ),
    )
  }
  const cells = data.pastRuns.map(({ startedAt, commit, branch }, run) => {
    const result = byRun.get(run)
    const where = [formatDate(startedAt), branch, commit?.slice(0, 7)].filter(Boolean).join(', ')
    if (!result) return cell(null, `${where}: not in this run.`)
    const { outcome, durationMs, error } = result
    return cell(
      outcome,
      `${where}: ${OUTCOME_NAMES[outcome].toLowerCase()}, ${formatDuration(durationMs)}. `,
      error === undefined ? undefined : data.pastErrors[error],
    )
  })
  return h(
    'section',
    { class: 'block' },
    h('h3', {}, 'History'),
    h('p', {}, texts.join(' ')),
    h(
      'ol',
      { class: 'cells', role: 'list', 'aria-label': 'This test in earlier runs, oldest first' },
      ...cells,
      cell(test.outcome, `This run: ${verdictOf(test).toLowerCase()}.`),
    ),
    readout,
  )
}

export interface DetailEvents {
  onTry: (tryNumber: number) => void
  onClose: () => void
  linkOf: (index: number, tryNumber: number) => string
}

export const defaultTry = (test: ReportTest): number => {
  const failed = test.tries.findIndex(({ outcome }) => outcome === 'failed')
  return failed === -1 ? test.tries.length : failed + 1
}

export const detailView = (
  data: ReportData,
  index: number,
  tryNumber: number | null,
  events: DetailEvents,
): HTMLElement => {
  const test = data.tests[index]!
  const { title, outcome, label, source, tries } = test
  const wanted = Math.min(tryNumber ?? defaultTry(test), tries.length)
  const shown = tries[wanted - 1]!
  const earlier = tries
    .slice(0, wanted - 1)
    .findIndex(({ error }) => isSameError(error, shown.error))

  const tabs =
    tries.length < 2
      ? null
      : h(
          'div',
          { class: 'tabs', role: 'tablist', 'aria-label': 'Tries' },
          ...tries.map((each, position) =>
            h(
              'button',
              {
                type: 'button',
                role: 'tab',
                id: `try-${position + 1}`,
                class: 'tab',
                'aria-controls': 'try-panel',
                'aria-selected': String(position + 1 === wanted),
                tabindex: position + 1 === wanted ? 0 : -1,
                on: { click: () => events.onTry(position + 1) },
              },
              glyph(each.outcome),
              h('span', {}, `Try ${position + 1}`),
              h('small', {}, formatDuration(each.durationMs)),
            ),
          ),
        )

  const panel = h(
    'div',
    tabs
      ? { id: 'try-panel', role: 'tabpanel', 'aria-labelledby': `try-${wanted}`, class: 'panel' }
      : { class: 'panel' },
    earlier >= 0 && shown.error
      ? h('p', { class: 'quiet' }, `The same error as on try ${earlier + 1}.`)
      : null,
    shown.error ? errorView(shown.error) : null,
    !shown.error && shown.outcome === 'passed' && tries.length > 1
      ? h('p', { class: 'quiet' }, 'This try passed. The tries before it hold the errors.')
      : null,
    shown.artifacts
      ? h(
          'section',
          { class: 'block' },
          h('h3', {}, 'Files'),
          h('ul', { class: 'files', role: 'list' }, ...shown.artifacts.map(artifactView)),
        )
      : null,
    stepsView(shown),
  )

  return h(
    'article',
    { class: 'detail-body', 'aria-labelledby': 'test-title' },
    h(
      'div',
      { class: 'detail-top' },
      h(
        'button',
        { type: 'button', class: 'button back', on: { click: events.onClose } },
        'Back to the tests',
      ),
      h('p', { class: 'place' }, [source, placeOf(test)].filter(Boolean).join(' · ')),
    ),
    h(
      'h2',
      { id: 'test-title', tabindex: -1 },
      h('bdi', {}, title),
      label ? h('span', { class: 'label' }, label) : null,
    ),
    h(
      'div',
      { class: `verdict ${outcome}` },
      h('p', {}, glyph(outcome), verdictOf(test)),
      h(
        'span',
        { class: 'quiet' },
        formatDuration(shown.durationMs),
        shown.startMs === undefined ? null : `, ${formatDuration(shown.startMs)} into the run`,
      ),
      copyButton('Copy link', () => events.linkOf(index, wanted)),
    ),
    tabs,
    panel,
    historyView(data, test),
  )
}

export const overviewView = (data: ReportData, hrefOf: (index: number) => string): HTMLElement => {
  const slowest = data.tests
    .map((test, index) => ({ test, index }))
    .filter(({ test }) => test.outcome !== 'skipped')
    .sort((a, b) => b.test.durationMs - a.test.durationMs)
    .slice(0, 10)
  const longest = Math.max(1, slowest[0]?.test.durationMs ?? 1)
  if (slowest.length === 0) {
    return h('p', { class: 'quiet empty' }, 'Choose a test to read what happened to it.')
  }
  return h(
    'article',
    { class: 'detail-body' },
    h('h2', {}, 'Where the time went'),
    h('p', { class: 'quiet' }, 'The slowest tests of this run. Choose any test to read it.'),
    h(
      'ol',
      { class: 'slowest', role: 'list' },
      ...slowest.map(({ test, index }) => {
        const bar = h('i', { class: 'slow-bar' })
        bar.style.width = `${(test.durationMs / longest) * 100}%`
        return h(
          'li',
          {},
          h('a', { href: hrefOf(index) }, h('bdi', {}, test.title)),
          h('span', {}, formatDuration(test.durationMs)),
          bar,
        )
      }),
    ),
  )
}
