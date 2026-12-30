import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runDiscord } from '../commands/discord'
import { type FlakyRow, renderFlakyTable } from '../commands/flaky'
import { type Gate, renderGate, runGate } from '../commands/gate'
import { runReport } from '../commands/report'
import { printable, printableJson, printableLines } from '../printable'

const ESC = '\u001b'
const COMMANDS = [
  'pays\n::add-mask::cart',
  'pays\r\n::error file=a.ts::cart',
  'pays ##[add-mask]cart',
  'pays ##vso[task.setvariable variable=a]cart',
  `pays ${ESC}]52;c;Y2FydA==\u0007`,
  'pays\u2028::warning::cart',
  'pays \u202etrac',
]

const COMMAND = /^\s*::[\w-]+.*::|##(?:vso)?\[|[\p{Cc}\u2028\u2029\u202a-\u202e]/u

const isPlain = (output: string): boolean =>
  output.split(/\r?\n/).every((line) => !COMMAND.test(line))

const gateOf = (name: string): Gate => ({
  commitSha: 'a'.repeat(40),
  branch: 'topic',
  baseBranch: 'main',
  newFailures: 1,
  knownFlakes: 0,
  strictness: 'new',
  verdict: 'block',
  tests: [
    {
      testIdentityId: 'test-1',
      filePath: `tests/${name}.spec.ts`,
      title: name,
      status: 'fail',
      score: 0.5,
      quarantined: false,
      classification: 'new_failure',
    },
  ],
})

const rowOf = (name: string): FlakyRow => ({
  testIdentityId: 'test-1',
  title: name,
  suite: 'cart',
  filePath: `tests/${name}.spec.ts`,
  score: 0.5,
  quarantined: false,
})

const answerWith = (body: unknown) => (async () => Response.json(body)) as typeof fetch

const gateParams = { endpoint: 'https://api.test', token: 'fmk_x', commit: 'a'.repeat(40) }

describe('printable', () => {
  it.each(COMMANDS)('prints %j as the text of one line', (name) => {
    expect(isPlain(name)).toBe(false)
    expect(isPlain(printable(name))).toBe(true)
    expect(printable(name)).not.toContain('\n')
  })

  it('separates the colons a line starts with', () => {
    expect(printable('::error::cart')).toBe(': :error::cart')
    expect(printable('  ::error::cart')).toBe('  : :error::cart')
  })

  it('leaves ordinary names as they are', () => {
    const names = [
      'cart › pays [chromium] #42',
      'Std::Vector::push_back ## heading',
      'кошик оплачує 🛒 👩‍👩‍👧',
      'C:\\repo\\tests\\cart.spec.ts',
      'سلة التسوق',
    ]
    expect(names.map(printable)).toEqual(names)
  })

  it('keeps the lines and the headings of a longer text', () => {
    const text = '## Gate\n\n| Test | Score |\n|---|---|\n| pays | 0.50 |'
    expect(printableLines(text)).toBe(text)
  })

  it.each(COMMANDS)('writes %j as JSON with the same value and no command', (name) => {
    expect(JSON.parse(printableJson({ name }))).toEqual({ name })
    expect(printableJson({ name })).not.toMatch(/##|\n/)
  })
})

describe('the output of a command', () => {
  let cwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'flakemetry-printable-'))
    mkdirSync(join(cwd, '.git'))
  })

  afterEach(() => rmSync(cwd, { recursive: true, force: true }))

  it.each(COMMANDS)('has %j only as text in the gate table', (name) => {
    const output = renderGate(gateOf(name))
    expect(isPlain(output)).toBe(true)
    expect(output.split('\n')).toHaveLength(2)
  })

  it.each(COMMANDS)('has %j only as text in the list of flaky tests', (name) => {
    const output = renderFlakyTable([rowOf(name), rowOf('pays')])
    expect(isPlain(output)).toBe(true)
    expect(output.split('\n')).toHaveLength(2)
  })

  it('gives the gate as JSON with the names as they are', async () => {
    const gate = gateOf(COMMANDS.join(' '))
    const params = { ...gateParams, base: 'main', json: true }

    const { stdout } = await runGate({ ...params, fetchImpl: answerWith({ found: true, gate }) })

    expect(JSON.parse(stdout)).toEqual(gate)
    expect(stdout).not.toContain('##')
  })

  it('names a file it cannot read on one line', () => {
    writeFileSync(join(cwd, 'a ##[error]b.xml'), '<testsuites')

    const { stderr } = runReport({ files: ['.'], cwd, env: {} })

    expect(stderr).toContain('could not read a # #[error]b.xml')
    expect(isPlain(stderr)).toBe(true)
  })

  it.each(COMMANDS)('previews a Discord message with %j only as text', async (name) => {
    const text = name.replaceAll(ESC, '&#x241b;').replaceAll('\u0007', '')
    writeFileSync(
      join(cwd, 'junit.xml'),
      `<testsuites><testsuite name="cart"><testcase name="pays" classname="cart" file="a.ts" time="1"><failure message="${text}">x</failure></testcase></testsuite></testsuites>`,
    )

    const { stdout } = await runDiscord({ files: ['junit.xml'], cwd, env: {}, dryRun: true })

    expect(stdout).toContain('pays')
    expect(isPlain(stdout)).toBe(true)
  })
})
