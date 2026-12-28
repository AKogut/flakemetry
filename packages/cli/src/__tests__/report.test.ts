import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { ReportData } from '@flakemetry/html-reporter'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runReport } from '../commands/report'
import { buildProgram } from '../index'

let cwd: string

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'flakemetry-report-'))
  mkdirSync(join(cwd, '.git'))
})

interface Sample {
  title?: string
  status?: 'pass' | 'fail'
  day?: number
  ciRunId?: string
  path?: string
}

const save = (
  file: string,
  { title = 'pays', status = 'pass', day = 1, ciRunId, path }: Sample = {},
): void => {
  const startedAt = `2026-12-0${day}T10:00:00.000Z`
  mkdirSync(dirname(join(cwd, file)), { recursive: true })
  const batch = {
    rootDir: relativeRoot(file),
    contractVersion: '0.1.0',
    idempotencyKey: 'name-of-a-run',
    resource: {
      ciProvider: ciRunId ? 'github_actions' : 'local',
      ciRunId: ciRunId ?? null,
      commitSha: 'abc1234',
      branch: 'main',
      trigger: 'push',
    },
    run: { status: status === 'fail' ? 'failed' : 'passed', startedAt, finishedAt: startedAt },
    executions: [
      {
        filePath: 'shop.spec.ts',
        suite: '',
        title,
        status,
        attempt: 1,
        startedAt,
        durationMs: 5,
        error: status === 'fail' ? { message: 'Error: boom' } : null,
        artifacts: path ? [{ name: 'shot', contentType: 'image/png', path }] : null,
      },
    ],
  }
  writeFileSync(join(cwd, file), JSON.stringify(batch))
}

const relativeRoot = (file: string): string => (file.includes('/') ? '..' : '.')

const run = (params: Partial<Parameters<typeof runReport>[0]>) =>
  runReport({ cwd, env: {}, ...params })

const readReport = (folder = 'flakemetry-report'): ReportData => {
  const html = readFileSync(join(cwd, folder, 'index.html'), 'utf8')
  return JSON.parse(/id="data">([^]*?)<\/script>/.exec(html)![1]!) as ReportData
}

describe('flakemetry report', () => {
  it('merges the files of one run, whatever wrote them', () => {
    save('results/shard-1.json')
    save('results/shard-2.json', { title: 'adds', status: 'fail' })
    writeFileSync(
      join(cwd, 'unit.xml'),
      '<testsuite><testcase classname="cart" name="counts" time="2" /></testsuite>',
    )
    const result = run({ files: ['results', 'unit.xml'], title: 'Nightly' })

    expect(result).toEqual({
      exitCode: 0,
      stdout: 'flakemetry: 1 failed, 2 passed. Report: flakemetry-report/index.html\n',
      stderr: '',
    })
    const report = readReport()
    expect(report).toMatchObject({ title: 'Nightly', run: { files: 3, passed: false } })
    expect(report.tests.map(({ title }) => title)).toEqual(['pays', 'adds', 'counts'])
  })

  it('names the suites, and tells what it could not read in the report too', () => {
    save('web.json')
    save('api.json')
    const suites = ['Web=web.json', 'API=api.json', 'iOS=ios/*.json']
    const result = run({ suites, output: 'out' })
    expect(result).toMatchObject({ exitCode: 0, stderr: 'flakemetry: no results in ios/*.json\n' })
    const report = readReport('out')
    expect(report.tests.map(({ source }) => source)).toEqual(['Web', 'API'])
    expect(report.notices).toEqual(['no results in ios/*.json'])
  })

  it('joins a spec file that WebdriverIO ran twice', () => {
    save('out/flakemetry-results-0-0.json', { status: 'fail' })
    save('out/flakemetry-results-0-0-retry1.json')
    run({ files: ['out'] })
    expect(readReport().counts).toEqual({ passed: 0, failed: 0, flaky: 1, skipped: 0 })
  })

  it('reads the files of one CI run as one earlier run', () => {
    save('run.json', { status: 'fail', day: 5 })
    save('past/1-a.json', { ciRunId: '1', day: 1 })
    save('past/1-b.json', { ciRunId: '1', day: 1, title: 'adds' })
    save('past/2.json', { ciRunId: '2', day: 2, status: 'fail' })
    save('past/local.json', { day: 3 })
    run({ files: ['run.json'], history: ['past'] })
    const report = readReport()
    expect(report.pastRuns).toHaveLength(3)
    expect(report.tests[0]!.past!.map(({ outcome }) => outcome)).toEqual([
      'passed',
      'failed',
      'passed',
    ])
  })

  it('does not call a run passed when a file of it cannot be read', () => {
    save('r/good.json')
    writeFileSync(join(cwd, 'r/cut.json'), '{"executions": [')
    const { exitCode, stdout } = run({ files: ['r'] })
    expect(exitCode).toBe(0)
    expect(stdout).toContain('some results are missing, 1 passed')
    expect(readReport().run.passed).toBe(false)
  })

  it('reads the JUnit files of one folder as one run until a test comes again', () => {
    const xml = (name: string, day: number, test: string): void => {
      mkdirSync(join(cwd, 'old'), { recursive: true })
      const time = `2026-12-0${day}T10:00:00Z`
      const text = `<testsuite timestamp="${time}"><testcase classname="${test}" name="works" /></testsuite>`
      writeFileSync(join(cwd, 'old', name), text)
    }
    xml('a-1.xml', 1, 'A')
    xml('b-1.xml', 1, 'B')
    xml('a-2.xml', 2, 'A')
    xml('b-2.xml', 2, 'B')
    save('run.json')
    run({ files: ['run.json'], history: ['old'] })
    expect(readReport().pastRuns).toHaveLength(2)
  })

  it('takes the history of each suite by its name', () => {
    save('chrome.json')
    save('firefox.json', { status: 'fail' })
    save('old/chrome.json', { ciRunId: '1' })
    save('old/firefox.json', { ciRunId: '1', status: 'fail' })
    const suites = ['Chrome=chrome.json', 'Firefox=firefox.json']
    run({ suites, history: ['Chrome=old/chrome.json', 'Firefox=old/firefox.json'] })
    const { pastRuns, tests } = readReport()
    expect(pastRuns).toHaveLength(1)
    expect(tests.map(({ past }) => past!.map(({ outcome }) => outcome))).toEqual([
      ['passed'],
      ['failed'],
    ])
  })

  describe('results that do not name their run', () => {
    const native = (file: string, day?: number, test = 'opens'): void => {
      mkdirSync(dirname(join(cwd, file)), { recursive: true })
      const time = day === undefined ? '' : ` timestamp="2026-12-0${day}T10:20:00Z"`
      const text = `<testsuite${time}><testcase classname="App" name="${test}" /></testsuite>`
      writeFileSync(join(cwd, file), text)
    }
    const suites = ['Web=run.json', 'Native=native.xml']
    const pastOf = () => {
      const { pastRuns, tests } = readReport()
      return [pastRuns!.length, ...tests.map(({ past }) => past?.map(({ run: each }) => each))]
    }

    beforeEach(() => {
      save('run.json', { day: 5 })
      native('native.xml', 5)
    })

    it('belong to the run whose reporter wrote into the same folder', () => {
      for (const day of [1, 2]) save(`old/${day}/web/run.json`, { ciRunId: `${day}`, day })
      native('old/1/native/results.xml', 1)
      native('old/2/native/results.xml')
      const { stderr } = run({ suites, history: ['Web=old/*/web', 'Native=old/*/native'] })
      expect(stderr).toBe('')
      expect(pastOf()).toEqual([2, [0, 1], [0, 1]])
    })

    it('stay runs of their own when the folder holds several runs', () => {
      for (const day of [1, 2]) save(`old/web/${day}.json`, { ciRunId: `${day}`, day })
      native('old/native/1.xml', 1)
      native('old/native/2.xml')
      const { stderr } = run({ suites, history: ['Web=old/web', 'Native=old/native'] })
      expect(stderr).toContain('does not say when it ran: old/native/2.xml')
      expect(pastOf()).toEqual([3, [0, 2], [1]])
    })

    it('stay runs of their own when they ran on another day', () => {
      save('old/web/1.json', { ciRunId: '1', day: 1 })
      native('old/native/3.xml', 3)
      run({ suites, history: ['Web=old/web', 'Native=old/native'] })
      expect(pastOf()).toEqual([2, [0], [1]])
    })

    it('are not joined to a run when a test comes twice', () => {
      save('old/web/1.json', { ciRunId: '1', day: 1 })
      native('old/native/a.xml')
      native('old/native/b.xml')
      const { stderr } = run({ suites, history: ['Web=old/web', 'Native=old/native'] })
      expect(stderr).toContain('old/native/a.xml, old/native/b.xml')
      expect(pastOf()).toEqual([1, [0], undefined])
    })
  })

  it('says which earlier results have no date', () => {
    save('run.json')
    writeFileSync(join(cwd, 'old.xml'), '<testsuite><testcase name="a" /></testsuite>')
    const { exitCode, stderr } = run({ files: ['run.json'], history: ['old.xml'] })
    expect(exitCode).toBe(0)
    expect(stderr).toContain(
      'left out of the history, because it does not say when it ran: old.xml',
    )
  })

  it('copies the files of this workspace and no others', () => {
    const outside = join(mkdtempSync(join(tmpdir(), 'flakemetry-elsewhere-')), 'other.png')
    writeFileSync(outside, 'png')
    writeFileSync(join(cwd, 'shot.png'), 'png')
    save('own.json', { path: 'shot.png' })
    save('foreign.json', { path: outside, title: 'adds' })
    run({ files: ['own.json', 'foreign.json'] })
    const files = readReport().tests.map(({ tries }) => tries[0]!.artifacts![0])
    expect(files).toEqual([
      { name: 'shot', contentType: 'image/png', href: 'artifacts/artifact-1.png' },
      { name: 'shot', contentType: 'image/png', missing: 'the file could not be copied' },
    ])
  })

  it('links the CI run it was made in', () => {
    save('run.json')
    run({ files: ['run.json'], env: { GITHUB_REPOSITORY: 'acme/shop', GITHUB_RUN_ID: '7' } })
    expect(readReport().links).toEqual([
      { label: 'CI run', url: 'https://github.com/acme/shop/actions/runs/7' },
    ])
  })

  it('writes nothing without results, and says so', () => {
    expect(run({ files: ['gone.json'] })).toEqual({
      exitCode: 1,
      stdout: '',
      stderr:
        'flakemetry: no results in gone.json\nflakemetry: no report was written, there are no results\n',
    })
    expect(run({}).stderr).toBe('flakemetry: name the result files, or pass --suite\n')
  })

  it('reads its options from the command line', async () => {
    save('run.json', { path: 'shot.png' })
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    await buildProgram(cwd, {}).parseAsync(
      ['report', 'run.json', '--output', 'html', '--title', 'Smoke', '--no-artifacts'],
      { from: 'user' },
    )
    stdout.mockRestore()
    const report = readReport('html')
    expect(report.title).toBe('Smoke')
    expect(report.tests[0]!.tries[0]!.artifacts![0]!.missing).toBe('it was not copied')
  })
})
