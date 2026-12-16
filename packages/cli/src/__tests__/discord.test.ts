import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { type DiscordParams, runDiscord, webhookEndpoint } from '../commands/discord'
import type { DiscordMessage } from '../discord-message'
import { buildProgram } from '../index'

const SECRET = 'secret-part'
const WEBHOOK = `https://discord.com/api/webhooks/123/${SECRET}`

const passing = '<testsuite><testcase classname="cart" name="adds" time="1" /></testsuite>'
const failing =
  '<testsuite><testcase classname="cart" name="pays"><failure message="boom" /></testcase></testsuite>'

const cwd = mkdtempSync(join(tmpdir(), 'flakemetry-discord-'))
writeFileSync(join(cwd, 'passing.xml'), passing)
writeFileSync(join(cwd, 'failing.xml'), failing)

const answering = (...responses: Response[]) => vi.fn(async () => responses.shift()!)

const sent = () => new Response('{}', { status: 200 })

const late = Object.assign(new Error(WEBHOOK), { name: 'TimeoutError' })
const leaky = new TypeError(`fetch failed: ${WEBHOOK}`, { cause: { code: 'ENOTFOUND' } })

const run = async (fetchImpl: unknown, params: Partial<DiscordParams> = {}) => {
  const result = await runDiscord({
    files: ['failing.xml'],
    cwd,
    env: { FLAKEMETRY_DISCORD_WEBHOOK: WEBHOOK },
    fetchImpl: fetchImpl as typeof fetch,
    ...params,
  })
  expect(`${result.stdout}${result.stderr}`).not.toContain(SECRET)
  return result
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('posting the report', () => {
  it('sends several suites as one message, with the missing one named', async () => {
    const fetchImpl = answering(sent())
    const result = await run(fetchImpl, {
      files: [],
      suites: ['Web=passing.xml', 'API = failing.xml', 'iOS=missing/*.json'],
      title: 'Nightly regression',
    })

    expect(result).toEqual({
      exitCode: 0,
      stdout: 'flakemetry: posted the report to Discord\n',
      stderr: 'flakemetry: no results in missing/*.json\n',
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`https://discord.com/api/v10/webhooks/123/${SECRET}?wait=true`)
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' })
    const message = JSON.parse(String(init.body)) as DiscordMessage
    expect(message.allowed_mentions).toEqual({ parse: [] })
    expect(message.embeds).toHaveLength(1)
    expect(message.embeds[0].title).toBe(
      'Nightly regression: 1 failed, 1 suite without results, 1 passed',
    )
    expect(message.embeds[0].description.split('\n')).toEqual([
      '✓ **Web**: 1 passed in 1s',
      '✗ **API**: 0 passed, 1 failed in under 1s',
      '✗ **iOS**: no results',
    ])
  })

  it('stays quiet with --only-failures until something needs a look', async () => {
    const fetchImpl = answering(sent(), sent())
    const quiet = await run(fetchImpl, { files: ['passing.xml'], onlyFailures: true })
    expect(quiet.stdout).toContain('nothing posted')
    expect(fetchImpl).not.toHaveBeenCalled()

    await run(fetchImpl, { onlyFailures: true })
    await run(fetchImpl, { files: ['missing.xml'], onlyFailures: true })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('prints the message with --dry-run, needing no webhook', async () => {
    const fetchImpl = answering()
    const result = await run(fetchImpl, { dryRun: true, env: {} })

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('Test run: 1 failed')
    expect(result.stdout).toContain('1 failed: boom\n• cart › pays')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('the webhook', () => {
  it('may be missing, as it is for forks, and that is one line and no failure', async () => {
    const fetchImpl = answering()
    const result = await run(fetchImpl, { env: {}, failOnError: true })

    expect(result).toEqual({
      exitCode: 0,
      stdout: '',
      stderr: 'flakemetry: nothing posted — FLAKEMETRY_DISCORD_WEBHOOK is not set\n',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each([
    `http://discord.com/api/webhooks/123/${SECRET}`,
    `https://discord.com.evil.test/api/webhooks/123/${SECRET}`,
    `https://evil.test/api/webhooks/123/${SECRET}`,
    `https://discord.com@evil.test/api/webhooks/123/${SECRET}`,
    `https://discord.com:8443/api/webhooks/123/${SECRET}`,
    `https://discord.com/api/webhooks/../users/${SECRET}`,
    `https://discord.com/api/webhooks/${SECRET}`,
    SECRET,
  ])('is refused when it is %s', async (webhook) => {
    const fetchImpl = answering()
    const env = { FLAKEMETRY_DISCORD_WEBHOOK: webhook }
    const result = await run(fetchImpl, { env })

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('is not a Discord webhook URL')
    expect((await run(fetchImpl, { env, failOnError: true })).exitCode).toBe(1)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('may use the old host, and keeps the thread it names', () => {
    const webhook = `https://discordapp.com/api/webhooks/123/${SECRET}?thread_id=9`

    expect(webhookEndpoint(webhook)).toBe(
      `https://discordapp.com/api/v10/webhooks/123/${SECRET}?thread_id=9&wait=true`,
    )
  })
})

describe('when Discord does not take the message', () => {
  const limited = (seconds: string) =>
    new Response('{}', { status: 429, headers: { 'retry-after': seconds } })

  it('waits as long as a 429 asks and tries once more', async () => {
    const sleep = vi.fn(async () => undefined)
    const fetchImpl = answering(limited('3'), sent())

    expect((await run(fetchImpl, { sleep })).stdout).toContain('posted the report')
    expect(sleep).toHaveBeenCalledExactlyOnceWith(3000)

    const body = new Response('{"retry_after":1.2}', { status: 429 })
    const again = answering(body, limited('1'), sent())
    expect((await run(again, { sleep })).stderr).toContain('Discord answered 429')
    expect(sleep).toHaveBeenLastCalledWith(2000)
    expect(again).toHaveBeenCalledTimes(2)
  })

  it('gives up when the wait is longer than a minute', async () => {
    const sleep = vi.fn(async () => undefined)
    const result = await run(answering(limited('61')), { sleep })

    expect(result.stderr).toContain('Discord asked to wait 61 seconds')
    expect(sleep).not.toHaveBeenCalled()
  })

  it.each([
    ['Discord answered 404', () => answering(new Response('', { status: 404 }))],
    ['could not reach Discord (ENOTFOUND)', () => vi.fn().mockRejectedValue(leaky)],
    ['Discord did not answer within 10 seconds', () => vi.fn().mockRejectedValue(late)],
  ])('says "%s" and fails only with --fail-on-error', async (reason, fetchImpl) => {
    const result = await run(fetchImpl())

    expect(result).toEqual({
      exitCode: 0,
      stdout: '',
      stderr: `flakemetry: the report was not posted — ${reason}\n`,
    })
    expect((await run(fetchImpl(), { failOnError: true })).exitCode).toBe(1)
  })
})

describe('the options', () => {
  it.each([
    { params: { files: [] }, message: 'name the result files' },
    { params: { suites: ['Web'] }, message: '--suite must be' },
    { params: { suites: ['=junit.xml'] }, message: '--suite must be' },
    { params: { historyUrl: 'javascript:alert(1)' }, message: '--history-url must be' },
  ])('exit with 1 when they are wrong: $params', async ({ params, message }) => {
    const result = await run(answering(), params)

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(message)
  })

  it('reach the command from the command line', async () => {
    let printed = ''
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      printed += String(chunk)
      return true
    })
    const suites = ['--suite', 'Web=passing.xml', '--suite', 'API=failing.xml']
    const options = ['--dry-run', '--title', 'Smoke', '--history-url', 'https://acme.test/(all)']

    await buildProgram(cwd, {}).parseAsync(['node', 'flakemetry', 'discord', ...suites, ...options])

    expect(printed).toContain('Smoke: 1 failed, 1 passed')
    expect(printed).toContain('• cart › pays (API)')
    expect(printed).toContain('[History](https://acme.test/%28all%29)')
  })
})
