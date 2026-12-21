import {
  type FailureGroup,
  isBroken,
  oneLine,
  type ReportedTest,
  type RunReport,
  type SuiteReport,
  testCount,
} from './run-report'

export interface DiscordField {
  name: string
  value: string
}

export interface DiscordEmbed {
  title: string
  url?: string
  description: string
  color: number
  fields: DiscordField[]
}

export interface DiscordMessage {
  embeds: [DiscordEmbed]
  allowed_mentions: { parse: string[] }
}

export interface ReportLink {
  label: string
  url: string
}

const MAX_TITLE = 256
const MAX_FIELD_NAME = 256
const MAX_FIELD_VALUE = 1024
const MAX_TOTAL = 6000
const MAX_DESCRIPTION = 2000
const MAX_TEST_NAME = 240
const MAX_FIRST_ERROR = 160
const MIN_FIRST_ERROR = 24
const MAX_SUITE_NAME = 80
const MAX_ERRORS = 10
const MAX_TESTS_PER_FIELD = 10
const ROOM_FOR_MORE = 20
const ROOM_FOR_MORE_ERRORS = 80

const RED = 0xdc2626
const AMBER = 0xf5a800
const GREEN = 0x16a34a

const RUN_LABEL = 'Run'

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

const counted = (counts: Record<string, number>): string[] => {
  const some = Object.entries(counts).filter(([, count]) => count > 0)
  return some.map(([label, count]) => `${count} ${label}`)
}

const clipEscaped = (text: string, limit: number): string => {
  if (text.length <= limit) return text
  let kept = ''
  for (const piece of text.match(/\\?./gsu) ?? []) {
    if (kept.length + piece.length >= limit) break
    kept += piece
  }
  return `${kept}…`
}

const plainText = (text: string, limit: number): string =>
  clipEscaped(oneLine(text).replace(/[\\`*_~|<>[\]]/g, '\\$&'), limit)

const fitLines = (lines: readonly string[], limit: number, most = lines.length): string => {
  const kept: string[] = []
  let room = limit - ROOM_FOR_MORE
  for (const line of lines.slice(0, most)) {
    room -= line.length + 1
    if (room < 0) break
    kept.push(line)
  }
  const rest = lines.length - kept.length
  return [...kept, ...(rest > 0 ? [`and ${rest} more`] : [])].join('\n')
}

const formatDuration = (durationMs: number): string => {
  const seconds = Math.round(durationMs / 1000)
  if (seconds < 1) return 'under 1s'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 1) return `${seconds}s`
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

const problemsOf = (suite: SuiteReport): string[] => {
  const problems: string[] = []
  if (testCount(suite) > 0) {
    if (suite.failedWithoutTest) problems.push('the run did not pass, though no test failed')
    if (suite.emptyInputs > 0) problems.push(`no results in ${plural(suite.emptyInputs, 'path')}`)
  }
  if (suite.unreadableFiles > 0) {
    problems.push(`${plural(suite.unreadableFiles, 'file')} could not be read`)
  }
  return problems
}

const numbersOf = (suite: SuiteReport): string => {
  if (testCount(suite) === 0) return 'no results'
  const { passed, failed, flaky, skipped, durationMs } = suite
  const counts = [`${passed} passed`, ...counted({ failed, flaky, skipped })]
  return `${counts.join(', ')} in ${formatDuration(durationMs)}`
}

const suiteLine = (suite: SuiteReport): string => {
  const mark = isBroken(suite) ? '✗' : suite.flaky > 0 ? '!' : '✓'
  const details = [numbersOf(suite), ...problemsOf(suite)].join('; ')
  return `${mark} **${plainText(suite.name, MAX_SUITE_NAME)}**: ${details}`
}

const verdictOf = ({ suites }: RunReport): string => {
  const total = (outcome: 'passed' | 'failed' | 'flaky' | 'skipped'): number =>
    suites.reduce((sum, suite) => sum + suite[outcome], 0)
  const silent = suites.filter((suite) => testCount(suite) === 0).length

  const parts = counted({ failed: total('failed') })
  if (silent > 0) {
    parts.push(suites.length === 1 ? 'no results' : `${plural(silent, 'suite')} without results`)
  }
  if (parts.length === 0 && suites.some(isBroken)) parts.push('incomplete')
  parts.push(...counted({ flaky: total('flaky'), passed: total('passed') }))
  return parts.length > 0 ? parts.join(', ') : `${total('skipped')} skipped`
}

const colorOf = ({ suites }: RunReport): number => {
  if (suites.some(isBroken)) return RED
  return suites.some((suite) => suite.flaky > 0) ? AMBER : GREEN
}

const testLines = (
  tests: readonly ReportedTest[],
  severalSuites: boolean,
  beforeError: string,
): string => {
  const names = tests.map(({ name, suite }) => {
    const origin = severalSuites ? ` (${plainText(suite, MAX_SUITE_NAME)})` : ''
    return `• ${plainText(name, MAX_TEST_NAME)}${origin}`
  })
  const listed = names.slice(0, MAX_TESTS_PER_FIELD)
  const explained = tests.slice(0, listed.length).filter((test) => test.firstError).length
  const taken = listed.reduce((sum, name) => sum + name.length + 1, ROOM_FOR_MORE)
  const share = Math.floor((MAX_FIELD_VALUE - taken) / explained) - beforeError.length - 1
  const room = Math.min(MAX_FIRST_ERROR, share)
  const lines = names.map((name, index) => {
    const error = tests[index]?.firstError
    return error && room >= MIN_FIRST_ERROR
      ? `${name}${beforeError}${plainText(error, room)}`
      : name
  })
  return fitLines(lines, MAX_FIELD_VALUE, MAX_TESTS_PER_FIELD)
}

const sizeOf = (fields: readonly DiscordField[]): number =>
  fields.reduce((sum, { name, value }) => sum + name.length + value.length, 0)

const failureFields = (
  failures: readonly FailureGroup[],
  room: number,
  severalSuites: boolean,
): DiscordField[] => {
  const fields: DiscordField[] = []
  for (const { error, tests } of failures.slice(0, MAX_ERRORS)) {
    const count = `${tests.length} failed: `
    const field = {
      name: `${count}${plainText(error, MAX_FIELD_NAME - count.length)}`,
      value: testLines(tests, severalSuites, ', first try: '),
    }
    if (sizeOf([...fields, field]) > room - ROOM_FOR_MORE_ERRORS) break
    fields.push(field)
  }

  const hidden = failures.slice(fields.length)
  if (hidden.length > 0) {
    const tests = hidden.reduce((sum, group) => sum + group.tests.length, 0)
    fields.push({
      name: `and ${plural(hidden.length, 'more error')}`,
      value: plural(tests, 'failed test'),
    })
  }
  return fields
}

export const linksOf = (
  env: Record<string, string | undefined>,
  historyUrl?: string,
): ReportLink[] => {
  const links: ReportLink[] = []
  const { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: runId, GITHUB_SHA: sha } = env
  if (repository) {
    const home = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repository}`
    if (runId) links.push({ label: RUN_LABEL, url: `${home}/actions/runs/${runId}` })
    if (sha) links.push({ label: `Commit ${sha.slice(0, 7)}`, url: `${home}/commit/${sha}` })
  }
  if (historyUrl) links.push({ label: 'History', url: historyUrl })
  return links
}

export const buildDiscordMessage = (
  report: RunReport,
  title: string,
  links: readonly ReportLink[] = [],
): DiscordMessage => {
  const severalSuites = report.suites.length > 1
  const verdict = verdictOf(report)
  const heading = `${plainText(title, MAX_TITLE - verdict.length - 2)}: ${verdict}`
  const description = fitLines(report.suites.map(suiteLine), MAX_DESCRIPTION)

  const closing: DiscordField[] = []
  if (report.flaky.length > 0) {
    closing.push({
      name: `${report.flaky.length} flaky, passed only on a retry`,
      value: testLines(report.flaky, severalSuites, ': '),
    })
  }
  if (links.length > 0) {
    closing.push({
      name: 'Links',
      value: links.map(({ label, url }) => `[${label}](${url})`).join(' · '),
    })
  }

  const room = MAX_TOTAL - heading.length - description.length - sizeOf(closing)
  const run = links.find(({ label }) => label === RUN_LABEL)
  return {
    embeds: [
      {
        title: heading,
        ...(run ? { url: run.url } : {}),
        description,
        color: colorOf(report),
        fields: [...failureFields(report.failures, room, severalSuites), ...closing],
      },
    ],
    allowed_mentions: { parse: [] },
  }
}

export const renderMessage = ({ embeds: [embed] }: DiscordMessage): string => {
  const fields = embed.fields.map(({ name, value }) => `${name}\n${value}`)
  return [embed.title, embed.description, ...fields].join('\n\n')
}
