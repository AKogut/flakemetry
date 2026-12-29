import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ReportData } from '../data'
import JestReporter from '../jest'
import PlaywrightReporter from '../playwright'
import VitestReporter from '../vitest'

let root: string
let said: string[]

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'flakemetry-runners-'))
  said = []
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    said.push(String(text))
    return true
  })
  vi.stubGlobal('fetch', vi.fn())
  vi.stubEnv('FLAKEMETRY_ENDPOINT', 'https://ingest.test')
  vi.stubEnv('FLAKEMETRY_TOKEN', 'fmk_test')
})

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const readReport = (folder = 'flakemetry-report'): ReportData => {
  const html = readFileSync(join(root, folder, 'index.html'), 'utf8')
  return JSON.parse(/id="data">([^]*?)<\/script>/.exec(html)![1]!) as ReportData
}

const file = () => ({
  type: 'suite',
  name: 'money.test.ts',
  filepath: join(root, 'money.test.ts'),
  tasks: [
    { type: 'test', name: 'adds', result: { state: 'pass', duration: 3, startTime: Date.now() } },
  ],
})

const runVitest = async (reporter: VitestReporter): Promise<void> => {
  reporter.onInit({ config: { root } })
  reporter.onTestRunStart()
  await reporter.onTestRunEnd([{ task: file() }], [], 'passed')
}

describe('the reporters of the runners', () => {
  it('write the report beside the config of Vitest and send nothing', async () => {
    await runVitest(new VitestReporter({ title: 'Units' }))
    const report = readReport()
    expect(report).toMatchObject({ title: 'Units', counts: { passed: 1 } })
    expect(report.tests[0]).toMatchObject({ file: 'money.test.ts', title: 'adds' })
    expect(said.at(-1)).toMatch(/^flakemetry: 1 passed\. Report: .+index\.html\n$/)
  })

  it('write once when Vitest calls both of its hooks', async () => {
    const reporter = new VitestReporter()
    await runVitest(reporter)
    await reporter.onFinished([file()])
    expect(said.filter((line) => line.includes('Report:'))).toHaveLength(1)
  })

  it('write again after each run, with the runs before', async () => {
    const reporter = new VitestReporter({ history: 'history' })
    await runVitest(reporter)
    reporter.onWatcherRerun()
    await reporter.onTestRunEnd([{ task: file() }], [], 'passed')
    expect(readReport().pastRuns).toHaveLength(1)
    expect(readReport().tests[0]!.past).toHaveLength(1)
  })

  it('keep no history of a watch mode, which would start it again', async () => {
    const reporter = new VitestReporter({ history: 'history' })
    reporter.onInit({ config: { root, watch: true } })
    reporter.onTestRunStart()
    await reporter.onTestRunEnd([{ task: file() }], [], 'passed')
    const results = { startTime: Date.now(), numFailedTests: 0, testResults: [] }
    for (const mode of [{ watch: true }, { watchAll: true }]) {
      const jest = new JestReporter({ rootDir: root, ...mode }, { history: 'history' })
      await jest.onRunComplete(undefined, results)
    }
    expect(readReport().counts).toBeDefined()
    expect(existsSync(join(root, 'history'))).toBe(false)
  })

  it('leave the terminal to another reporter in Playwright', async () => {
    const reporter = new PlaywrightReporter({ outputDir: 'out/html' })
    expect(reporter.printsToStdio()).toBe(false)
    const suite = { type: 'root', title: '', project: () => undefined }
    reporter.onBegin({ configFile: join(root, 'playwright.config.ts'), rootDir: root }, suite)
    reporter.onTestEnd(
      {
        id: '1',
        title: 'pays',
        parent: suite,
        location: { file: join(root, 'shop.spec.ts') },
        expectedStatus: 'passed',
      },
      {
        retry: 0,
        status: 'failed',
        startTime: new Date(),
        duration: 12,
        error: { message: 'no' },
        attachments: [{ name: 'shot', contentType: 'image/png', body: Buffer.from('png') }],
      },
    )
    await reporter.onEnd({ status: 'failed' })
    expect(readReport('out/html').tests[0]).toMatchObject({
      title: 'pays',
      outcome: 'failed',
      tries: [{ artifacts: [{ name: 'shot', href: 'artifacts/artifact-1.png' }] }],
    })
    expect(readFileSync(join(root, 'out/html/artifacts/artifact-1.png'), 'utf8')).toBe('png')
  })

  it('leave the last report alone when Playwright only lists the tests', async () => {
    const run = async (tests: number): Promise<void> => {
      const reporter = new PlaywrightReporter({ history: 'history' })
      const config = { configFile: join(root, 'playwright.config.ts'), rootDir: root }
      reporter.onBegin(config, { allTests: () => Array.from({ length: tests }) })
      await reporter.onEnd({ status: 'passed' })
    }
    const ownFolders = (): string[] =>
      readdirSync(process.env.TMPDIR!).filter((name) => name.startsWith('flakemetry-html-'))
    vi.stubEnv('TMPDIR', mkdtempSync(join(tmpdir(), 'flakemetry-tmp-')))

    await runVitest(new VitestReporter())
    said = []
    await run(3)
    expect(said).toEqual([])
    expect(readReport().counts.passed).toBe(1)
    expect(ownFolders()).toEqual([])

    await run(0)
    expect(said.at(-1)).toMatch(/^flakemetry: no tests\. Report: /)
    expect(readReport().counts.passed).toBe(0)
  })

  it('take their options as the second argument in Jest', async () => {
    const reporter = new JestReporter({ rootDir: root }, { title: 'Stock' })
    await reporter.onRunComplete(undefined, {
      startTime: Date.now(),
      numFailedTests: 0,
      testResults: [
        {
          testFilePath: join(root, 'stock.test.js'),
          testResults: [{ title: 'counts', ancestorTitles: [], status: 'passed', duration: 2 }],
        },
      ],
    })
    expect(readReport()).toMatchObject({ title: 'Stock', counts: { passed: 1 } })
  })

  it('say why there is no report, and let the run end', async () => {
    writeFileSync(join(root, 'taken'), 'a file')
    await expect(runVitest(new VitestReporter({ outputDir: 'taken' }))).resolves.toBeUndefined()
    expect(said.at(-1)).toMatch(/^flakemetry: the HTML report was not written \(.+\)\n$/)
    expect(existsSync(join(root, 'flakemetry-report'))).toBe(false)
  })

  it('still write the report when the history cannot be kept', async () => {
    mkdirSync(join(root, 'locked'))
    writeFileSync(join(root, 'locked/history'), 'a file')
    await runVitest(new VitestReporter({ history: 'locked/history' }))
    expect(readReport().counts.passed).toBe(1)
    expect(said.at(-1)).toContain('the history was not kept')
  })
})
