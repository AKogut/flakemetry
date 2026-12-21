import { describe, expect, it } from 'vitest'

import { renderOverview } from '../lib/overview.mjs'

const PROJECTS = ['playwright', 'restful-booker', 'mobile', 'flakemetry'].map((slug) => ({
  slug,
  projectId: slug,
  name: `${slug} suite`,
  repo: `AKogut/${slug}`,
  summary: 'A suite.',
}))

const at = (date) => ({ startedAt: new Date(date) })
const FIRST = at('2026-08-06T05:00:00Z')
const LAST = at('2026-11-04T05:00:00Z')
const NO_TESTS = ['2026-10-24T08:00:00Z', '2026-10-26T08:00:00Z', '2026-10-26T09:00:00Z'].map(at)

const runRow = (variant, status) => ({
  id: `${variant}-${status}`,
  variant,
  status,
  storedExecutions: 1,
  passedCount: 1,
  failedCount: 0,
  flakyCount: 0,
})

const OUTAGE = { id: 'outage', passedCount: 106, failedCount: 22, flakyCount: 0 }
const FAILED_THAT_NIGHT = [
  ...Array.from({ length: 19 }, (_, index) => ({
    testIdentityId: `shared-${index}`,
    errorMessage: `AssertionError: expected ${index % 2 ? 500 : 403} to be 200`,
  })),
  { testIdentityId: 'a', errorMessage: 'Error: Test timed out in 45000ms.' },
  { testIdentityId: 'b', errorMessage: 'Error: Property failed after 1 tests' },
  { testIdentityId: 'c', errorMessage: 'AssertionError: expected undefined to be defined' },
]

const scoreRow = (score, title) => ({
  score,
  reasonCodes: [{ code: 'PASS_ON_RERUN' }],
  identity: { title, params: null, fingerprint: `sha256:${title.padEnd(16, '0')}` },
})

const BROWSER_TESTS = [
  { id: 'trace', title: 'a span opens in the drawer', fingerprint: 'sha256:0123456789abcdefff' },
  {
    id: 'cost',
    title: 'cost switches to a shorter window',
    fingerprint: 'sha256:fedcba9876543210ff',
  },
]

const fakePrisma = ({
  runCount = 3,
  first = FIRST,
  last = LAST,
  outage = OUTAGE,
  scores = [],
  policy = null,
  browserTests = [],
} = {}) => ({
  run: {
    count: async () => runCount,
    findFirst: async ({ orderBy }) => {
      if (!orderBy) return outage
      return orderBy.startedAt === 'asc' ? first : last
    },
    findMany: async ({ where }) => {
      if (where.status !== 'failed') {
        return [runRow('appium-ios', 'canceled'), runRow('appium-ios', 'failed')]
      }
      return where.projectId === 'restful-booker' ? NO_TESTS : []
    },
  },
  testExecution: {
    count: async () => 1,
    groupBy: async ({ where }) =>
      where.identity
        ? browserTests.map((test, index) => ({
            testIdentityId: test.id,
            _avg: { durationMs: 2400 - index * 1000 },
          }))
        : [],
    findMany: async () => FAILED_THAT_NIGHT,
  },
  testIdentity: {
    count: async () => 1,
    findMany: async ({ where }) => (where.id ? browserTests : []),
  },
  flakyScore: { findMany: async ({ where }) => (where.projectId === 'mobile' ? scores : []) },
  projectPolicy: { findUnique: async () => policy },
})

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const rowOf = (html, label) =>
  text(new RegExp(`<tr><td>${label}</td>(.*?)</tr>`).exec(html)[1])
    .trim()
    .split(' ')

describe('renderOverview', () => {
  it('says "1 run" and not "1 runs"', async () => {
    const page = text(await renderOverview(fakePrisma({ runCount: 1 }), PROJECTS))
    expect(page).toContain('1 run ')
    expect(page).not.toContain('1 runs')
  })

  it('shows one date when a project has one day of history', async () => {
    const page = text(await renderOverview(fakePrisma({ first: LAST, last: LAST }), PROJECTS))
    expect(page).toContain('Nov 4, 2026.')
    expect(page).not.toContain('to Nov 4, 2026')
  })

  it('shows a range otherwise', async () => {
    const page = text(await renderOverview(fakePrisma(), PROJECTS))
    expect(page).toContain('Aug 6, 2026 to Nov 4, 2026.')
  })

  it('counts runs and nights apart for the runs where no test ran', async () => {
    const page = text(await renderOverview(fakePrisma(), PROJECTS))
    expect(page).toContain('3 runs on 2 nights so far')
  })

  it('states that a pass on a reconstructed green night is inferred', async () => {
    const page = text(await renderOverview(fakePrisma(), PROJECTS))
    expect(page).toContain('the pass of each test is inferred')
    expect(page).not.toContain('which test passed or failed on which night is real')
  })

  it('does not claim that every outage is set aside', async () => {
    const page = text(await renderOverview(fakePrisma(), PROJECTS))
    expect(page).not.toContain('An outage is not a flake')
    expect(page).toContain('A partial outage is set aside too')
    expect(page).toContain(
      'On Aug 31, 2026 the hosted platform failed 22 of the 128 tests that ran',
    )
    expect(page).toContain('19 of them failed with the same error')
    expect(page).toContain('The other 3 failed in their own way and still count')
  })

  it('leaves the partial outage out when that run is not in the history', async () => {
    const page = text(await renderOverview(fakePrisma({ outage: null }), PROJECTS))
    expect(page).not.toContain('A partial outage is set aside too')
  })

  it('sends readers to a page that links to tests, not to the runs', async () => {
    const html = await renderOverview(fakePrisma(), PROJECTS)
    expect(html).toContain('<a href="playwright/suite-health.html">suite health</a>')
    expect(text(html)).not.toContain('then a test to see')
  })

  it('keeps a cancelled job out of the red count and says what it means', async () => {
    const html = await renderOverview(fakePrisma(), PROJECTS)
    expect(rowOf(html, 'Cancelled before it finished')).toEqual(['0', '1', '0', '0'])
    expect(rowOf(html, 'Went red')).toEqual(['0', '1', '0', '0'])
    expect(text(html)).toContain('A cancelled job was stopped before it finished')
  })

  it('marks a score against the project bar and never as healthy', async () => {
    const scores = [scoreRow(0.9, 'over'), scoreRow(0.45, 'near'), scoreRow(0.29, 'below')]
    const html = await renderOverview(fakePrisma({ scores }), PROJECTS)

    expect(html).toContain('<span class="score-badge" data-band="reached">0.90</span>')
    expect(html).toContain('<span class="score-badge" data-band="approaching">0.45</span>')
    expect(html).toContain('<span class="score-badge" data-band="below">0.29</span>')
  })

  it('reads the bar from the project policy', async () => {
    const html = await renderOverview(
      fakePrisma({ scores: [scoreRow(0.29, 'below')], policy: { flakyThreshold: 0.3 } }),
      PROJECTS,
    )

    expect(html).toContain('<span class="score-badge" data-band="approaching">0.29</span>')
  })

  it('links back to the docs and the repository from the top of the page', async () => {
    const html = await renderOverview(fakePrisma(), PROJECTS)
    const header = /<header class="overview-header">([\s\S]*?)<\/header>/.exec(html)[1]

    expect(header).toContain('<a href="https://akogut.github.io/flakemetry/">Docs</a>')
    expect(header).toContain('<a href="https://github.com/AKogut/flakemetry">GitHub</a>')
  })

  it('lists the browser tests of its own suite, slowest first, linked to their pages', async () => {
    const withBrowserSuite = PROJECTS.map((project) =>
      project.slug === 'flakemetry' ? { ...project, browserSuite: 'apps/web-e2e/' } : project,
    )
    const html = await renderOverview(fakePrisma({ browserTests: BROWSER_TESTS }), withBrowserSuite)

    expect(html).toContain(
      '<a href="flakemetry/tests/0123456789abcdef.html">a span opens in the drawer</a>',
    )
    expect(html.indexOf('a span opens in the drawer')).toBeLessThan(
      html.indexOf('cost switches to a shorter window'),
    )
    expect(text(html)).toContain('2.4s')
    expect(text(html)).toContain('then a trace to see what the browser did')
  })

  it('says nothing about browser tests when no project has a browser suite', async () => {
    const html = await renderOverview(fakePrisma({ browserTests: BROWSER_TESTS }), PROJECTS)
    expect(html).not.toContain('Browser test')
  })

  it('does not count the suites in its description', async () => {
    expect(await renderOverview(fakePrisma(), PROJECTS)).not.toContain('three public')
  })

  it('lists the analysed failures with the model that wrote them', async () => {
    const entry = {
      project: PROJECTS[2],
      test: { id: 'login', title: 'logs <in>', fingerprint: 'sha256:0123456789abcdefff' },
      runId: 'night-1',
      error: 'Not hittable.',
      tests: 3,
      likelyCause: `A dialog <b>covered</b> the form. ${'It stayed there for long. '.repeat(8)}The end.`,
      confidence: 0.62,
      model: 'stand-in-1',
    }
    const html = await renderOverview(fakePrisma(), PROJECTS, [entry])
    expect(html).toContain('<a href="mobile/tests/0123456789abcdef.html">logs &lt;in&gt;</a>')
    expect(html).toContain('A dialog &lt;b&gt;covered&lt;/b&gt; the form.')
    expect(html).not.toContain('The end.')
    expect(text(html)).toContain('Open the test for the rest of it')
    expect(html).toContain('<code>stand-in-1</code>')
    expect(text(html)).toContain('1 different failure on these pages carries')
    expect(text(html)).toContain('and 2 more')
    expect(text(html)).toContain('62%')
    expect(html).not.toContain('needs a model key')

    const again = { ...entry, test: { ...entry.test, title: 'logs out' } }
    const merged = await renderOverview(fakePrisma(), PROJECTS, [entry, again])
    expect(merged).not.toContain('logs out')
    expect(text(merged)).toContain('2 different failures on these pages carry')
  })

  it('says a key is missing when nothing was analysed', async () => {
    const html = await renderOverview(fakePrisma(), PROJECTS)
    expect(html).toContain('needs a model key')
    expect(html).not.toContain('why-it-failed')
  })
})
