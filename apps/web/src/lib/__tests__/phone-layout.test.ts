import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { type SortKey, SORTS } from '../flaky-sort'

const APP = join(__dirname, '..', '..', 'app')
const css = [
  join(APP, 'globals.css'),
  ...['charts', 'pages', 'trace', 'search'].map((name) => join(APP, 'styles', `${name}.css`)),
]
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n')

const pagesUnder = (directory: string): string[] =>
  readdirSync(directory).flatMap((entry) => {
    const full = join(directory, entry)
    if (statSync(full).isDirectory()) return pagesUnder(full)
    return entry === 'page.tsx' ? [full] : []
  })

const stackedTables = pagesUnder(APP).flatMap((page) =>
  [
    ...readFileSync(page, 'utf8').matchAll(
      /<table className="table-stack[^"]*">[\s\S]*?<\/table>/g,
    ),
  ].map(([table]) => ({ page, table })),
)

const withoutPhoneRules = css.replace(/@media \(max-width: [\d.]+px\) \{[\s\S]*?\n\}\n?/g, '')

describe('the dashboard on a phone', () => {
  it('stacks the wide tables', () => {
    expect(stackedTables.map(({ page }) => page.split('[projectId]/')[1]).sort()).toEqual([
      'cost/page.tsx',
      'flaky/page.tsx',
      'runs/page.tsx',
      'settings/notifications/page.tsx',
      'suite-health/page.tsx',
      'test-cases/page.tsx',
      'tests/[testId]/page.tsx',
    ])
  })

  it('labels a stacked cell with the heading of its own column', () => {
    for (const { table } of stackedTables) {
      const headings = [
        ...[...table.matchAll(/<th\b[^>]*>([^<{]+)<\/th>/g)].map(([, text]) => text!.trim()),
        ...[...table.matchAll(/\{sorted\('(\w+)'\)\}/g)].map(
          ([, key]) => SORTS[key as SortKey].label,
        ),
      ]
      const labels = [...table.matchAll(/data-label="([^"]+)"/g)].map(([, label]) => label)
      for (const label of labels) expect(headings).toContain(label)
    }
  })

  it('keeps every phone rule out of the desktop layout', () => {
    for (const name of ['table-stack', 'stack-main', 'stack-optional', 'sidebar-project']) {
      expect(css).toContain(name)
      expect(withoutPhoneRules).not.toContain(name)
    }
    expect(withoutPhoneRules).toMatch(/\.sidebar \{[^}]*width: 232px;[^}]*height: 100vh;/)
    expect(withoutPhoneRules).toMatch(
      /\.main \{\s+flex: 1;\s+padding: 1\.75rem 2rem 3rem;\s+max-width: 1320px;/,
    )
  })

  it('never hides sideways overflow on the page itself', () => {
    expect(css).not.toMatch(/(html|body)[^{}]*\{[^}]*overflow(-x)?: hidden/)
  })
})
