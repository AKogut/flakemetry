import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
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

  it('does not keep a run without tests', () => {
    keepRun(folder, batchOf([]))
    expect(readHistory(folder)).toEqual([])
  })
})
