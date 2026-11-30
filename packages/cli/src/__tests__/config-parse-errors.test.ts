import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ConfigFileError, resolveConfig, tryResolveConfig } from '../config-loader'
import { buildProgram } from '../index'

const BROKEN = [
  {
    label: 'a tab in the indentation',
    body: 'endpoint: https://ingest.flakemetry.test\nflaky:\n\tthreshold: 0.7\n',
    issue: 'line 3, column 1: Tabs are not allowed as indentation',
  },
  {
    label: 'an unclosed quote',
    body: 'endpoint: "https://ingest.flakemetry.test\nflaky:\n  threshold: 0.7\n',
    issue: 'line 1, column 11: Missing closing "quote',
  },
  {
    label: 'a duplicate key',
    body: 'endpoint: https://ingest.flakemetry.test\nendpoint: https://other.flakemetry.test\n',
    issue: 'line 2, column 1: Map keys must be unique',
  },
] as const

const [TABS] = BROKEN

const withConfig = (body: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-parse-'))
  writeFileSync(join(dir, 'flakemetry.yml'), body)
  return dir
}

const diagnosis = (dir: string, issue: string): string =>
  `${join(dir, 'flakemetry.yml')} is not valid YAML:\n  - ${issue}`

const notYaml = (dir: string, issue: string): ConfigFileError =>
  new ConfigFileError(join(dir, 'flakemetry.yml'), diagnosis(dir, issue))

const withReport = (dir: string): string => {
  const reports = join(dir, 'reports')
  mkdirSync(reports)
  writeFileSync(
    join(reports, 'one.xml'),
    '<testsuite name="s" timestamp="2026-01-01T00:00:00Z"><testcase classname="a" name="b" time="1"/></testsuite>',
  )
  return reports
}

const COMMANDS: { name: string; args: (dir: string) => string[] }[] = [
  { name: 'config', args: () => ['config'] },
  { name: 'config --json', args: () => ['config', '--json'] },
  { name: 'upload', args: (dir) => ['upload', join(dir, 'missing.json')] },
  { name: 'junit', args: (dir) => ['junit', join(dir, 'missing.xml')] },
  { name: 'allure', args: (dir) => ['allure', join(dir, 'missing')] },
  { name: 'xcresult', args: (dir) => ['xcresult', join(dir, 'missing.json')] },
  { name: 'import', args: (dir) => ['import', withReport(dir)] },
  { name: 'flaky', args: () => ['flaky'] },
  { name: 'quarantine', args: () => ['quarantine', 'some-test'] },
]

const exitWith = (code: number) => ['run', '--', process.execPath, '-e', `process.exit(${code})`]

let stdout: string[]
let stderr: string[]

beforeEach(() => {
  stdout = []
  stderr = []
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout.push(String(chunk))
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk))
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

const cli = async (dir: string, args: string[]): Promise<number | string | undefined | null> => {
  await buildProgram(dir, {}).parseAsync(['node', 'flakemetry', ...args])
  return process.exitCode
}

describe('reading a flakemetry.yml that is not YAML', () => {
  it.each(BROKEN)('names the file, the line and the column for $label', ({ body, issue }) => {
    const dir = withConfig(body)

    expect(() => resolveConfig(dir, {})).toThrow(notYaml(dir, issue))
  })

  it('lists every problem in the file', () => {
    const dir = withConfig(`${TABS.body}endpoint: https://other.flakemetry.test\n`)

    expect(() => resolveConfig(dir, {})).toThrow(
      notYaml(dir, `${TABS.issue}\n  - line 4, column 1: Map keys must be unique`),
    )
  })

  it('names an alias that points nowhere', () => {
    const dir = withConfig('endpoint: *nowhere\n')

    expect(() => resolveConfig(dir, {})).toThrow(
      notYaml(dir, 'Unresolved alias (the anchor must be set before the alias): nowhere'),
    )
  })

  it('says so when the file cannot be read at all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-parse-'))
    mkdirSync(join(dir, 'flakemetry.yml'))

    expect(() => resolveConfig(dir, {})).toThrow(
      `could not read ${join(dir, 'flakemetry.yml')}: EISDIR`,
    )
  })

  it('reports it without raising for the commands that carry on', () => {
    const dir = withConfig(TABS.body)

    expect(tryResolveConfig(dir, {})).toEqual({
      resolved: null,
      error: diagnosis(dir, TABS.issue),
    })
  })
})

describe('every command that needs the file', () => {
  it.each(COMMANDS)('$name stops on it with the diagnosis', async ({ args }) => {
    const dir = withConfig(TABS.body)

    await expect(cli(dir, args(dir))).rejects.toThrow(notYaml(dir, TABS.issue))
  })
})

describe('flakemetry doctor', () => {
  it.each(BROKEN)('fails the config check for $label', async ({ body, issue }) => {
    const dir = withConfig(body)

    const code = await cli(dir, ['doctor'])

    expect(stdout.join('')).toContain(`✗ config: ${diagnosis(dir, issue)}\n`)
    expect(code).toBe(1)
  })

  it('keeps its JSON valid', async () => {
    const dir = withConfig(TABS.body)

    const code = await cli(dir, ['doctor', '--json'])

    const checks = JSON.parse(stdout.join('')) as { name: string; status: string; detail: string }[]
    expect(checks[0]).toEqual({
      name: 'config',
      status: 'fail',
      detail: diagnosis(dir, TABS.issue),
    })
    expect(code).toBe(1)
    expect(stderr.join('')).toBe('')
  })

  it('fails the config check for a file that parses but does not validate', async () => {
    const code = await cli(withConfig('flaky:\n  threshold: 1.5\n'), ['doctor'])

    expect(stdout.join('')).toContain('✗ config: invalid flakemetry configuration:')
    expect(code).toBe(1)
  })
})

describe('flakemetry run', () => {
  it.each(BROKEN)(
    'still runs the command and keeps its exit code for $label',
    async ({ body, issue }) => {
      const dir = withConfig(body)

      expect(await cli(dir, exitWith(3))).toBe(3)
      expect(stderr.join('')).toContain(
        `flakemetry: ignoring the config — ${diagnosis(dir, issue)}\n`,
      )
    },
  )

  it('keeps a green build green', async () => {
    expect(await cli(withConfig(TABS.body), exitWith(0))).toBe(0)
  })
})

const built = join(resolve(dirname(fileURLToPath(import.meta.url)), '../..'), 'dist/cli.js')

describe.skipIf(!existsSync(built))('the built flakemetry binary', { timeout: 20_000 }, () => {
  const binary = (dir: string, args: string[]) =>
    spawnSync(process.execPath, [built, ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    })

  it.each(BROKEN)('prints a diagnosis, not a stack, for $label', ({ body, issue }) => {
    const dir = realpathSync(withConfig(body))

    const result = binary(dir, ['config'])

    expect(result.stderr).toBe(`flakemetry: ${diagnosis(dir, issue)}\n`)
    expect(result.stdout).toBe('')
    expect(result.status).toBe(1)
  })

  it.each(COMMANDS)('exits 1 from $name with the diagnosis alone on stderr', ({ args }) => {
    const dir = realpathSync(withConfig(TABS.body))

    const result = binary(dir, args(dir))

    expect(result.stderr).toBe(`flakemetry: ${diagnosis(dir, TABS.issue)}\n`)
    expect(result.status).toBe(1)
  })

  it('reports it as a failed check from doctor', () => {
    const dir = realpathSync(withConfig(TABS.body))

    const result = binary(dir, ['doctor'])

    expect(result.stdout).toContain(`✗ config: ${diagnosis(dir, TABS.issue)}\n`)
    expect(result.stderr).toBe('')
    expect(result.status).toBe(1)
  })

  it.each([0, 3])('runs the wrapped command and exits %i with it', (code) => {
    const dir = realpathSync(withConfig(TABS.body))

    const result = binary(dir, exitWith(code))

    expect(result.stderr).toContain(
      `flakemetry: ignoring the config — ${diagnosis(dir, TABS.issue)}\n`,
    )
    expect(result.status).toBe(code)
  })
})
