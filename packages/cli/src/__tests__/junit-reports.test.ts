import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { type IngestRunBatch, ingestRunBatchSchema } from '@flakemetry/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { uploadParsedRun } from '../commands/junit'
import { buildProgram } from '../index'

const FIXTURES = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../../contracts/src/__tests__/fixtures',
)
const REPORTS = readdirSync(FIXTURES).filter((name) => name.endsWith('.xml'))
const TOO_DEEP = `${'<testsuite name="s">'.repeat(150)}<testcase name="t"/>${'</testsuite>'.repeat(150)}`
const GOOD = '<testsuite name="s"><testcase classname="a" name="b" time="1"/></testsuite>'

const ENV = { FLAKEMETRY_ENDPOINT: 'https://api.test', FLAKEMETRY_TOKEN: 'fmk_x' }

let dir: string
let sent: unknown[]
let stdout: string
let stderr: string
let exitCodeBefore: typeof process.exitCode

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fm-junit-'))
  sent = []
  stdout = ''
  stderr = ''
  exitCodeBefore = process.exitCode
  process.exitCode = undefined
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk)
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr += String(chunk)
    return true
  })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const batch = JSON.parse(String(init.body)) as IngestRunBatch
    sent.push(batch)
    const ack = { receiptId: 'receipt-1', acceptedExecutions: batch.executions.length }
    return new Response(JSON.stringify(ack), { status: 202 })
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  process.exitCode = exitCodeBefore
  rmSync(dir, { recursive: true, force: true })
})

const run = (...args: string[]) =>
  buildProgram(dir, ENV).parseAsync(['node', 'flakemetry', ...args])

const write = (name: string, content: string): string => {
  writeFileSync(join(dir, name), content)
  return join(dir, name)
}

const lines = (text: string): string[] => text.split('\n').filter((line) => line.trim() !== '')

describe('flakemetry junit', () => {
  it.each(REPORTS)('uploads %s', async (name) => {
    await run('junit', join(FIXTURES, name))

    expect(stderr).toBe('')
    expect(stdout).toMatch(/uploaded \d+ execution/)
    expect(process.exitCode).toBeUndefined()
    expect(sent).toHaveLength(1)
    expect(ingestRunBatchSchema.safeParse(sent[0]).error).toBeUndefined()
  })

  it.each([
    { what: 'cannot be read', xml: TOO_DEEP, says: 'could not parse' },
    { what: 'has no test cases', xml: '<testsuites/>', says: 'no test cases found' },
  ])('says in one line that a report $what and exits 0', async ({ xml, says }) => {
    await run('junit', write('junit.xml', xml))

    expect(lines(stderr)).toHaveLength(1)
    expect(stderr).toContain(says)
    expect(process.exitCode).toBeUndefined()
    expect(sent).toEqual([])
  })

  it('exits 1 for the same report with --fail-on-error', async () => {
    await run('junit', write('junit.xml', TOO_DEEP), '--fail-on-error')

    expect(lines(stderr)).toHaveLength(1)
    expect(process.exitCode).toBe(1)
  })
})

const FROM_CI = '/home/runner/work/app/app'

const filesIn = (batch: unknown): string[] => [
  ...new Set((batch as IngestRunBatch).executions.map(({ filePath }) => filePath)),
]

const reportFrom = (folder: string): string => {
  mkdirSync(join(dir, 'reports'), { recursive: true })
  const xml = readFileSync(join(FIXTURES, 'phpunit-11.xml'), 'utf8')
  return write('reports/phpunit.xml', xml.replaceAll(FROM_CI, folder))
}

describe.each(['junit', 'import'])('the paths in a report sent with flakemetry %s', (command) => {
  const relative = ['tests/Unit/CartTest.php', 'tests/Feature/CheckoutTest.php']
  const send = (folder: string, ...args: string[]) => {
    const report = reportFrom(folder)
    return run(command, command === 'junit' ? report : join(dir, 'reports'), ...args)
  }

  it('are relative to the current folder', async () => {
    await send(dir)

    expect(filesIn(sent[0])).toEqual(relative)
  })

  it('are relative to the current folder when the report has its real path', async () => {
    const real = realpathSync(dir)
    const link = join(real, 'link')
    mkdirSync(join(real, 'app'))
    symlinkSync(join(real, 'app'), link)
    const report = reportFrom(join(real, 'app'))
    const target = command === 'junit' ? report : join(dir, 'reports')

    await buildProgram(link, ENV).parseAsync(['node', 'flakemetry', command, target])

    expect(filesIn(sent[0])).toEqual(relative)
  })

  it.each([
    { what: 'a folder that is not on this machine', from: FROM_CI, given: () => FROM_CI },
    { what: 'a Windows folder', from: 'D:\\a\\app', given: () => 'D:\\a\\app' },
    { what: 'a folder next to this one', from: undefined, given: () => '../api' },
  ])('are relative to $what that was given', async ({ from, given }) => {
    await send(from ?? join(dir, '../api'), '--root-dir', given())

    expect(filesIn(sent[0])).toEqual(relative)
  })

  it('stay as they are outside of it', async () => {
    await send('/app')

    expect(filesIn(sent[0])).toEqual(relative.map((path) => `/app/${path}`))
  })
})

describe('uploadParsedRun', () => {
  it('returns what the contract refuses as one line instead of throwing', async () => {
    const outcome = await uploadParsedRun({
      run: {
        startedAt: null,
        executions: [{ filePath: '', suite: 's', title: 't', status: 'pass', durationMs: 1 }],
      },
      endpoint: ENV.FLAKEMETRY_ENDPOINT,
      token: ENV.FLAKEMETRY_TOKEN,
      env: {},
    })

    expect(outcome.status).toBe('failed')
    expect(outcome.reason).toMatch(/^the run cannot be stored: executions\.0\.filePath: [^\n]+$/)
    expect(sent).toEqual([])
  })
})

describe('flakemetry import', () => {
  const namesIn = (text: string): string[] =>
    lines(text).map((line) => /([\w-]+\.xml) — /.exec(line)?.[1] ?? line)

  it('sends the good reports and names each bad one in one line', async () => {
    const reports = join(dir, 'reports')
    mkdirSync(reports)
    copyFileSync(join(FIXTURES, 'pytest.xml'), join(reports, 'pytest.xml'))
    copyFileSync(join(FIXTURES, 'phpunit.xml'), join(reports, 'phpunit.xml'))
    write('reports/deep.xml', TOO_DEEP)
    write('reports/refused.xml', GOOD)
    symlinkSync(join(dir, 'nowhere.xml'), join(reports, 'gone.xml'))
    const refused = { [join(reports, 'refused.xml')]: { commitSha: 'not a sha' } }

    await run('import', reports, '--manifest', write('manifest.json', JSON.stringify(refused)))

    expect(sent).toHaveLength(2)
    for (const batch of sent) expect(ingestRunBatchSchema.safeParse(batch).error).toBeUndefined()
    expect(namesIn(stderr)).toEqual(['gone.xml', 'deep.xml', 'refused.xml'])
    expect(stderr).toContain('resource.commitSha')
    expect(stdout).toContain('imported 2 run(s), 18 execution(s), 1 failed, 2 skipped')
    expect(process.exitCode).toBe(1)
  })

  it('exits 0 when the bad reports could only be skipped', async () => {
    mkdirSync(join(dir, 'reports'))
    write('reports/good.xml', GOOD)
    write('reports/deep.xml', TOO_DEEP)

    await run('import', join(dir, 'reports'))

    expect(sent).toHaveLength(1)
    expect(namesIn(stderr)).toEqual(['deep.xml'])
    expect(process.exitCode).toBeUndefined()
  })

  it.each([
    { what: 'a directory that is not there', args: () => [join(dir, 'nowhere')] },
    {
      what: 'a manifest that is not JSON',
      args: () => [dir, '--manifest', write('manifest.json', '{')],
    },
    {
      what: 'a manifest that is not an object',
      args: () => [dir, '--manifest', write('manifest.json', 'null')],
    },
  ])('says in one line that it got $what and exits 1', async ({ args }) => {
    write('good.xml', GOOD)

    await run('import', ...args())

    expect(lines(stderr)).toHaveLength(1)
    expect(stderr).toContain('could not read')
    expect(process.exitCode).toBe(1)
    expect(sent).toEqual([])
  })
})
