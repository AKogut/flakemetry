import { setTimeout as pause } from 'node:timers/promises'

import {
  buildDiscordMessage,
  type DiscordMessage,
  linksOf,
  renderMessage,
} from '../discord-message'
import type { CommandModule } from '../registry'
import { needsAttention, readRunReport } from '../run-report'

const DEFAULT_TITLE = 'Test run'
const UNNAMED_SUITE = 'Tests'
const MAX_HISTORY_URL = 500
const REQUEST_TIMEOUT_SECONDS = 10
const LONGEST_WAIT_SECONDS = 60

const WEBHOOK_HOSTS = ['discord.com', 'discordapp.com']
const WEBHOOK_PATH = /^\/api\/webhooks\/(\d+\/[\w-]+)\/?$/

export const webhookEndpoint = (webhook: string): string | null => {
  if (!URL.canParse(webhook)) return null
  const url = new URL(webhook)
  const target = WEBHOOK_PATH.exec(url.pathname)?.[1]
  const isDiscord =
    url.protocol === 'https:' &&
    WEBHOOK_HOSTS.includes(url.hostname) &&
    !url.port &&
    !url.username &&
    !url.password
  if (!target || !isDiscord) return null
  url.pathname = `/api/v10/webhooks/${target}`
  url.searchParams.set('wait', 'true')
  return url.href
}

const secondsToWait = async (response: Response): Promise<number> => {
  const header = Number.parseFloat(response.headers.get('retry-after') ?? '')
  if (Number.isFinite(header)) return Math.max(0, header)
  const body = (await response.json().catch(() => null)) as { retry_after?: unknown } | null
  return typeof body?.retry_after === 'number' ? Math.max(0, body.retry_after) : 1
}

const reasonOf = (error: unknown): string => {
  const { name, cause } = error as { name?: string; cause?: { code?: unknown } }
  if (name === 'TimeoutError') {
    return `Discord did not answer within ${REQUEST_TIMEOUT_SECONDS} seconds`
  }
  return `could not reach Discord${typeof cause?.code === 'string' ? ` (${cause.code})` : ''}`
}

const postToDiscord = async (
  endpoint: string,
  message: DiscordMessage,
  { fetchImpl = fetch, sleep = pause }: Pick<DiscordParams, 'fetchImpl' | 'sleep'>,
): Promise<string | null> => {
  const post = (): Promise<Response> =>
    fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_SECONDS * 1000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
    })

  try {
    let response = await post()
    if (response.status === 429) {
      const seconds = Math.ceil(await secondsToWait(response))
      if (seconds > LONGEST_WAIT_SECONDS) {
        return `Discord asked to wait ${seconds} seconds, and the limit is ${LONGEST_WAIT_SECONDS}`
      }
      await sleep(seconds * 1000)
      response = await post()
    }
    return response.ok ? null : `Discord answered ${response.status}`
  } catch (error) {
    return reasonOf(error)
  }
}

const parseSuite = (value: string): { name: string; path: string } | null => {
  const [name = '', ...rest] = value.split('=')
  const path = rest.join('=').trim()
  return name.trim() && path ? { name: name.trim(), path } : null
}

const historyLink = (value: string): string | null => {
  if (!URL.canParse(value)) return null
  const { protocol, href } = new URL(value)
  const link = href.replaceAll('(', '%28').replaceAll(')', '%29')
  return ['http:', 'https:'].includes(protocol) && link.length <= MAX_HISTORY_URL ? link : null
}

export interface DiscordOptions {
  title?: string
  historyUrl?: string
  onlyFailures?: boolean
  dryRun?: boolean
  failOnError?: boolean
}

export interface DiscordParams extends DiscordOptions {
  files?: readonly string[]
  suites?: readonly string[]
  cwd: string
  env: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<unknown>
}

export interface DiscordResult {
  exitCode: number
  stdout: string
  stderr: string
}

const refused = (message: string): DiscordResult => ({
  exitCode: 1,
  stdout: '',
  stderr: `flakemetry: ${message}\n`,
})

export const runDiscord = async (params: DiscordParams): Promise<DiscordResult> => {
  const { files = [], suites = [], cwd, env } = params
  const pathsBySuite = new Map<string, string[]>()
  const addPaths = (name: string, paths: readonly string[]): void => {
    pathsBySuite.set(name, [...(pathsBySuite.get(name) ?? []), ...paths])
  }
  for (const value of suites) {
    const suite = parseSuite(value)
    if (!suite) return refused(`--suite must be "<name>=<file, folder or glob>", not "${value}"`)
    addPaths(suite.name, [suite.path])
  }
  if (files.length > 0) addPaths(UNNAMED_SUITE, files)
  if (pathsBySuite.size === 0) return refused('name the result files, or pass --suite')

  const history = params.historyUrl === undefined ? undefined : historyLink(params.historyUrl)
  if (history === null) {
    return refused(`--history-url must be a web address of up to ${MAX_HISTORY_URL} characters`)
  }

  const notPosted = (reason: string, notices = ''): DiscordResult => ({
    exitCode: params.failOnError ? 1 : 0,
    stdout: '',
    stderr: `${notices}flakemetry: the report was not posted — ${reason}\n`,
  })

  let endpoint: string | null = null
  if (!params.dryRun) {
    const webhook = env.FLAKEMETRY_DISCORD_WEBHOOK?.trim()
    if (!webhook) {
      const stderr = 'flakemetry: nothing posted — FLAKEMETRY_DISCORD_WEBHOOK is not set\n'
      return { exitCode: 0, stdout: '', stderr }
    }
    endpoint = webhookEndpoint(webhook)
    if (!endpoint) return notPosted('FLAKEMETRY_DISCORD_WEBHOOK is not a Discord webhook URL')
  }

  const inputs = [...pathsBySuite].map(([name, paths]) => ({ name, paths }))
  const report = readRunReport(inputs, cwd)
  const notices = report.notices.map((notice) => `flakemetry: ${notice}\n`).join('')
  if (params.onlyFailures && !needsAttention(report)) {
    const stdout = 'flakemetry: nothing posted — no test failed or was flaky\n'
    return { exitCode: 0, stdout, stderr: notices }
  }

  const title = params.title?.trim() || DEFAULT_TITLE
  const message = buildDiscordMessage(report, title, linksOf(env, history))
  if (endpoint === null) {
    return { exitCode: 0, stdout: `${renderMessage(message)}\n`, stderr: notices }
  }

  const failure = await postToDiscord(endpoint, message, params)
  if (failure !== null) return notPosted(failure, notices)
  return { exitCode: 0, stdout: 'flakemetry: posted the report to Discord\n', stderr: notices }
}

const collect = (value: string, previous: string[]): string[] => [...previous, value]

export const discordCommand: CommandModule = {
  name: 'discord',
  description: 'Post a report of one run to Discord, with no server',
  register: (program, context) => {
    program
      .command('discord')
      .description('Read the result files of one run and post one message to Discord')
      .argument('[files...]', 'reporter output, JUnit XML or xcresulttool JSON')
      .option('--suite <name=path>', 'a suite and its file, folder or glob', collect, [])
      .option('--title <text>', 'what ran, for example "Nightly regression"', DEFAULT_TITLE)
      .option('--history-url <url>', 'link to the history of the tests')
      .option('--only-failures', 'post only when a test or a suite needs a look', false)
      .option('--dry-run', 'print the message and send nothing', false)
      .option('--fail-on-error', 'exit with a non-zero code if the message is not sent', false)
      .action(async (files: string[], options: DiscordOptions & { suite: string[] }) => {
        const { suite: suites, ...rest } = options
        const { cwd, env } = context
        const result = await runDiscord({ ...rest, files, suites, cwd, env })

        if (result.stdout) process.stdout.write(result.stdout)
        if (result.stderr) process.stderr.write(result.stderr)
        if (result.exitCode !== 0) process.exitCode = result.exitCode
      })
  },
}
