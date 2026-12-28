import { describe, expect, it } from 'vitest'

import { escapeHtml } from '../lib/site.mjs'
import { HARD_NAMES } from '../lib/small-history.mjs'
import { LEAST_PAGES, missingFrom, shownBy } from '../lib/small-site.mjs'
import { PROJECTS } from '../projects.mjs'

const WEB = 'http://localhost:3000'

const NAMES = {
  '<trace>': '0123456789abcdef-01234567',
  '<test>': '0123456789abcdef',
  '<run>': '01234567',
  '<older>': '01234567',
}

const nameLike = (kind) => kind.replace(/<[a-z]+>/, (id) => NAMES[id])

const markupFor = (where, value) =>
  where === 'text' ? `<p>${escapeHtml(value)}</p>` : `<i ${where}="${escapeHtml(value)}"></i>`

const wholeSite = () => {
  const pages = new Map(
    PROJECTS.flatMap(({ slug }) =>
      ['overview', 'runs', 'flaky', 'suite-health', 'health', 'cost'].map((page) => [
        `${slug}/${page}.html`,
        '',
      ]),
    ),
  )
  for (const [kind, where, value] of shownBy(WEB)) {
    const page = nameLike(kind)
    pages.set(page, `${pages.get(page) ?? ''}${markupFor(where, value)}`)
  }
  for (let page = 0; pages.size < LEAST_PAGES; page += 1) pages.set(`mobile/runs/${page}.html`, '')
  return pages
}

describe('missingFrom', () => {
  it('accepts a site with every page and every name', () => {
    expect(missingFrom(wholeSite(), WEB)).toEqual([])
  })

  it('refuses an empty site', () => {
    const problems = missingFrom(new Map(), WEB)

    expect(problems[0]).toBe(`0 page(s), and there should be at least ${LEAST_PAGES}`)
    expect(problems.length).toBeGreaterThan(shownBy(WEB).length)
  })

  it('refuses a page whose window has no runs', () => {
    const pages = wholeSite()
    pages.set('mobile/suite-health.html', '<div class="empty">No runs in this window yet.</div>')

    expect(missingFrom(pages, WEB)).toEqual([
      'mobile/suite-health.html: No runs in this window yet.',
    ])
  })

  it('refuses a site that lost a page', () => {
    const pages = wholeSite()
    pages.delete('mobile/health.html')
    pages.set('mobile/other.html', '')

    expect(missingFrom(pages, WEB)).toEqual(['mobile/health.html: is not there'])
  })

  it('wants a name in the attribute, not only in the text', () => {
    const pages = wholeSite()
    pages.set('mobile/test-cases.html', markupFor('text', HARD_NAMES.markupCase))

    expect(missingFrom(pages, WEB)).toEqual([
      `mobile/test-cases.html: nothing has this in its title: ${HARD_NAMES.markupCase}`,
    ])
  })
})
