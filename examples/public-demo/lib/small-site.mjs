import { PROJECTS } from '../projects.mjs'
import { parsePage } from './site.mjs'
import { addressError, HARD_NAMES, LIKELY_CAUSES } from './small-history.mjs'

export const LEAST_PAGES = 150

const NEVER_EMPTY = [
  ...PROJECTS.flatMap(({ slug }) =>
    ['overview', 'runs', 'flaky', 'suite-health', 'health', 'cost'].map(
      (page) => `${slug}/${page}.html`,
    ),
  ),
  'mobile/test-cases.html',
]

const NAMED_BY_ID = [
  [/\/tests\/[0-9a-f]{16}-[0-9a-f]{8}\.html$/, '/tests/<trace>.html'],
  [/\/tests\/[0-9a-f]{16}\.html$/, '/tests/<test>.html'],
  [/\/runs\/[0-9a-f]{8}\.html$/, '/runs/<run>.html'],
  [/\/runs-[0-9a-f]{8}\.html$/, '/runs-<older>.html'],
]

export const kindOf = (page) =>
  NAMED_BY_ID.reduce((kind, [pattern, name]) => kind.replace(pattern, name), page)

export const shownBy = (web) => [
  ['index.html', 'text', LIKELY_CAUSES.playwright],
  ['index.html', 'text', LIKELY_CAUSES.flakemetry],
  ['playwright/suite-health.html', 'text', HARD_NAMES.markupTest],
  ['playwright/suite-health.html', 'aria-label', HARD_NAMES.markupSuite],
  ['playwright/runs/<run>.html', 'aria-label', HARD_NAMES.markupTest],
  ['playwright/tests/<test>.html', 'text', addressError(web)],
  ['playwright/tests/<test>.html', 'text', LIKELY_CAUSES.playwright],
  ['playwright/tests/<trace>.html', 'title', HARD_NAMES.markupStep],
  ['restful-booker/runs.html', 'text', 'no tests ran'],
  ['mobile/test-cases.html', 'title', HARD_NAMES.markupCase],
  ['flakemetry/suite-health.html', 'text', HARD_NAMES.signInFile],
  ['flakemetry/runs.html', 'text', 'Next page'],
  ['flakemetry/runs-<older>.html', 'text', 'Only the 30 most recent runs'],
  ['flakemetry/runs/<run>.html', 'text', addressError(web)],
  ['flakemetry/tests/<test>.html', 'text', HARD_NAMES.signInTest],
  ['flakemetry/tests/<test>.html', 'text', LIKELY_CAUSES.flakemetry],
  ['flakemetry/tests/<trace>.html', 'title', HARD_NAMES.markupStep],
]

const valuesOf = (document, where) =>
  where === 'text'
    ? [document.body.textContent]
    : [...document.querySelectorAll(`[${where}]`)].map((element) => element.getAttribute(where))

export const missingFrom = (pages, web) => {
  const parsed = [...pages].map(([page, html]) => ({
    kind: kindOf(page),
    document: parsePage(html),
  }))
  const problems = []
  if (pages.size < LEAST_PAGES) {
    problems.push(`${pages.size} page(s), and there should be at least ${LEAST_PAGES}`)
  }
  for (const page of NEVER_EMPTY) {
    const document = parsed.find(({ kind }) => kind === page)?.document
    const empty = document?.querySelector('.empty')
    if (!document) problems.push(`${page}: is not there`)
    else if (empty) problems.push(`${page}: ${empty.textContent}`)
  }
  for (const [page, where, value] of shownBy(web)) {
    const isShown = parsed.some(
      ({ kind, document }) =>
        kind === page && valuesOf(document, where).some((candidate) => candidate.includes(value)),
    )
    if (!isShown) problems.push(`${page}: nothing has this in its ${where}: ${value}`)
  }
  return problems
}
