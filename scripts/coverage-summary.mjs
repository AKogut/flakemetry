import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const METRICS = ['lines', 'branches', 'functions', 'statements']
const BADGE_COLORS = [
  [90, 'brightgreen'],
  [80, 'green'],
  [70, 'yellowgreen'],
  [60, 'yellow'],
  [50, 'orange'],
  [0, 'red'],
]
const GUIDE = 'https://akogut.github.io/flakemetry/contributing/development#coverage'

const root = fileURLToPath(new URL('..', import.meta.url))
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

const listWorkspacePackages = () =>
  JSON.parse(
    execFileSync('pnpm', ['ls', '--recursive', '--depth', '-1', '--json'], {
      cwd: root,
      encoding: 'utf8',
    }),
  )
    .map((entry) => ({ name: entry.name, directory: relative(root, entry.path) }))
    .filter((pkg) => pkg.directory !== '')
    .sort((a, b) => a.directory.localeCompare(b.directory))

const runsVitest = (pkg) => {
  const { scripts = {} } = readJson(join(root, pkg.directory, 'package.json'))
  return /\bvitest\b/.test(scripts.test ?? '')
}

const readTotals = (pkg) => {
  const file = join(root, pkg.directory, 'coverage', 'coverage-summary.json')
  return existsSync(file) ? readJson(file).total : undefined
}

const addUp = (totals) =>
  Object.fromEntries(
    METRICS.map((metric) => [
      metric,
      {
        total: totals.reduce((sum, entry) => sum + entry[metric].total, 0),
        covered: totals.reduce((sum, entry) => sum + entry[metric].covered, 0),
      },
    ]),
  )

const tenthsOfPercent = ({ total, covered }) =>
  total === 0 ? undefined : Math.floor((covered * 1000) / total)

const formatPercent = (count) => {
  const tenths = tenthsOfPercent(count)
  return tenths === undefined ? 'n/a' : `${(tenths / 10).toFixed(1)}%`
}

const row = (label, totals) =>
  `| ${label} | ${METRICS.map((metric) => (totals ? formatPercent(totals[metric]) : 'not measured')).join(' | ')} |`

const describeRun = () => {
  const withDatabase = process.env.REQUIRE_DB === '1' && Boolean(process.env.DATABASE_URL)
  const commit = process.env.GITHUB_SHA ? ` at \`${process.env.GITHUB_SHA.slice(0, 7)}\`` : ''
  const database = withDatabase
    ? 'with the database tests'
    : 'without a database, so the tests that need Postgres skipped and these figures undercount'
  return `V8 coverage of every workspace package's Vitest suite on Node ${process.versions.node}${commit}, ${database}. Each package counts only its own source, reached by its own tests. The total adds up the counts of every package rather than averaging the rows. [What counts](${GUIDE}).`
}

const badgeFor = (lines) => {
  const percent = Math.floor((lines.covered * 100) / lines.total)
  const [, color] = BADGE_COLORS.find(([floor]) => percent >= floor)
  return { schemaVersion: 1, label: 'coverage', message: `${percent}%`, color }
}

const { values: options } = parseArgs({ options: { badge: { type: 'string' } } })

const workspace = listWorkspacePackages()
const suites = workspace.filter(runsVitest).map((pkg) => ({ ...pkg, totals: readTotals(pkg) }))
const measured = suites.filter((suite) => suite.totals)
const missing = suites.filter((suite) => !suite.totals)
const withoutSuite = workspace.filter((pkg) => !suites.some((suite) => suite.name === pkg.name))
const total = addUp(measured.map((suite) => suite.totals))
const browserSuite = workspace.find((pkg) => pkg.name === '@flakemetry/web-e2e')
const browserNote = browserSuite
  ? `\`@flakemetry/web\` counts what its Vitest suite reaches. Its pages and components are driven in Chromium and WebKit by the browser suite in \`${browserSuite.directory}\`, which runs in the dashboard workflow and is not part of this figure.`
  : null

const markdown = [
  '## Coverage',
  '',
  describeRun(),
  '',
  '| Package | Lines | Branches | Functions | Statements |',
  '| :-- | --: | --: | --: | --: |',
  ...suites.map((suite) => row(`\`${suite.name}\``, suite.totals)),
  `| **Total** | ${METRICS.map((metric) => `**${formatPercent(total[metric])}**`).join(' | ')} |`,
  '',
  `${total.lines.covered} of ${total.lines.total} lines covered across ${measured.length} packages.`,
  '',
  `Not in the figure, because they have no Vitest suite: ${withoutSuite.map((pkg) => `\`${pkg.name}\``).join(', ')}.`,
  '',
  ...(browserNote ? [browserNote, ''] : []),
].join('\n')

process.stdout.write(markdown)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)

if (missing.length > 0) {
  process.stderr.write(
    `No coverage summary for ${missing.map((suite) => suite.directory).join(', ')}. Run \`pnpm test:coverage\` first; every vitest config takes its coverage settings from coverage() in @flakemetry/build-config/vitest.\n`,
  )
  process.exitCode = 1
} else if (options.badge) {
  writeFileSync(options.badge, `${JSON.stringify(badgeFor(total.lines))}\n`)
}
