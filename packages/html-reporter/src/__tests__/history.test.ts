import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

import { buildReport, MAX_PAST_RUNS } from '../build-report'
import { keepRun, readHistory } from '../history'
import { batchOf, execution, runOf, STARTED } from './samples'

let folder: string

beforeEach(() => {
  folder = join(mkdtempSync(join(tmpdir(), 'flakemetry-history-')), 'history')
})

const kept = (day: number) => {
  const startedAt = new Date(STARTED.getTime() + day * 86_400_000)
  return batchOf(
    [
      execution('pays', 'fail', {
        error: { message: 'Error: password=hunter2222', stack: 'a stack' },
        artifacts: [{ name: 'a', contentType: 'image/png', path: 'a.png' }],
      }),
    ],
    { startedAt },
  )
}

describe('the folder with earlier runs', () => {
  it('gives back what the next report needs, without the rest', () => {
    keepRun(folder, kept(0))
    const { tests } = buildReport(runOf([execution('pays', 'pass')]), {
      history: readHistory(folder),
    })
    expect(tests[0]!.past).toMatchObject([{ run: 0, outcome: 'failed' }])

    const text = readFileSync(join(folder, readdirSync(folder)[0]!), 'utf8')
    for (const left of ['hunter2222', 'a stack', 'a.png']) expect(text).not.toContain(left)
  })

  it('keeps the newest runs and never touches other files', () => {
    keepRun(folder, kept(0))
    writeFileSync(join(folder, 'notes.json'), '{}')
    for (let day = 1; day <= MAX_PAST_RUNS; day += 1) keepRun(folder, kept(day))
    const names = readdirSync(folder)
    expect(names).toContain('notes.json')
    expect(names).toHaveLength(MAX_PAST_RUNS + 1)
    expect(names.some((name) => name.includes(String(STARTED.getTime())))).toBe(false)
  })

  it('skips a broken file and a folder that is not there', () => {
    expect(readHistory(folder)).toEqual([])
    keepRun(folder, kept(0))
    writeFileSync(join(folder, 'run-1700000000000-cut.json'), '{"exec')
    expect(readHistory(folder)).toHaveLength(1)
  })

  it('has no secret of a name, and still knows the test', () => {
    const secret = execution('signs in as bob@corp.com with token=abcdef123456', 'pass', {
      suite: 'password=hunter2222',
      params: { password: 'hunter3333', user: 'ann@corp.com', size: 3 },
    })
    keepRun(folder, batchOf([secret], { startedAt: new Date(STARTED.getTime() - 1000) }))
    const text = readFileSync(join(folder, readdirSync(folder)[0]!), 'utf8')
    for (const leak of ['corp.com', 'abcdef123456', 'hunter']) expect(text).not.toContain(leak)

    const { tests } = buildReport(runOf([secret]), { history: readHistory(folder) })
    expect(tests[0]!.past).toHaveLength(1)
  })

  it('does not mix up two tests whose names it had to clean', () => {
    const [admin, guest] = ['admin', 'guest'].map((user) => `logs in as ${user}@corp.com`)
    const executions = [execution(guest!, 'fail'), execution(admin!, 'pass')]
    keepRun(folder, batchOf(executions, { startedAt: new Date(STARTED.getTime() - 1000) }))
    const { tests } = buildReport(runOf([...executions].reverse()), {
      history: readHistory(folder),
    })
    expect(tests.map(({ past, sameNameRuns }) => [past, sameNameRuns])).toEqual([
      [undefined, [0]],
      [undefined, [0]],
    ])
  })

  it('knows an error whose details stand behind a long text', () => {
    const message = `Error: render mismatch\n${'markup '.repeat(400)}\nExpected: 5\nReceived: 6`
    const failure = execution('draws', 'fail', { error: { message } })
    keepRun(folder, batchOf([failure], { startedAt: new Date(STARTED.getTime() - 1000) }))
    const { tests } = buildReport(runOf([failure]), { history: readHistory(folder) })
    expect(tests[0]!.sameErrorBefore).toBe(1)
  })

  it('does not write through a link', () => {
    keepRun(folder, kept(0))
    const file = join(folder, readdirSync(folder)[0]!)
    const outside = join(folder, '..', 'outside.txt')
    writeFileSync(outside, 'mine')
    rmSync(file)
    symlinkSync(outside, file)
    keepRun(folder, kept(0))
    expect(readFileSync(outside, 'utf8')).toBe('mine')
  })

  it('does not keep a run without tests', () => {
    keepRun(folder, batchOf([]))
    expect(readHistory(folder)).toEqual([])
  })
})
