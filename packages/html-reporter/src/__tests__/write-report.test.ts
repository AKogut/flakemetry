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

import { beforeEach, describe, expect, it } from 'vitest'

import { sourceTryOf } from '../run-source'
import { writeReport } from '../write-report'
import { batchOf, execution } from './samples'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'flakemetry-write-'))
  writeFileSync(join(root, 'shot.png'), 'png')
  writeFileSync(join(root, 'page.html'), '<script>alert(1)</script>')
})

const write = (
  artifacts: { name: string; contentType: string; path: string }[],
  options: Partial<Parameters<typeof writeReport>[1]> = {},
) =>
  writeReport(
    [{ tries: [sourceTryOf(batchOf([execution('pays', 'fail', { artifacts })]), root)] }],
    {
      outputDir: join(root, 'report'),
      ...options,
    },
  ).data.tests[0]!.tries[0]!.artifacts

const png = { name: 'screenshot', contentType: 'image/png', path: 'shot.png' }

describe('the files next to a report', () => {
  it('are copied under names of the report, once each', () => {
    expect(write([png, png])).toEqual([
      { name: 'screenshot', contentType: 'image/png', href: 'artifacts/artifact-1.png' },
      { name: 'screenshot', contentType: 'image/png', href: 'artifacts/artifact-1.png' },
    ])
    expect(readdirSync(join(root, 'report/artifacts'))).toEqual(['artifact-1.png'])
  })

  it('never open as a page of their own', () => {
    const [html] = write([{ name: 'page.html', contentType: 'text/html', path: 'page.html' }])!
    expect(html!.href).toBe('artifacts/artifact-1.txt')
  })

  it('are named with a reason when they cannot be copied', () => {
    const reasons = write([
      { ...png, path: 'gone.png' },
      { ...png, path: '.' },
      { ...png, contentType: 'image/svg+xml' },
      { ...png, contentType: 'constructor' },
    ])!.map(({ missing }) => missing)
    expect(reasons).toEqual([
      'the file is not there',
      'it is not a file',
      'files of this type are not copied',
      'files of this type are not copied',
    ])
  })

  it('stay where they are when the check refuses them or nobody wants them', () => {
    const refuse = (): never => {
      throw new Error('outside')
    }
    expect(write([png], { checkArtifact: refuse })![0]!.missing).toBe(
      'the file could not be copied',
    )
    expect(write([png], { artifacts: false })![0]!.missing).toBe('it was not copied')
    expect(existsSync(join(root, 'report/artifacts'))).toBe(false)
  })

  it('of the report before are removed, and files of others are kept', () => {
    write([png, { ...png, contentType: 'text/plain' }])
    const folder = join(root, 'report/artifacts')
    writeFileSync(join(folder, 'mine.png'), 'mine')
    writeFileSync(join(folder, 'artifact-9.zip'), 'old')
    mkdirSync(join(folder, 'artifact-8.png'))
    write([png])
    expect(readdirSync(folder).sort()).toEqual(['artifact-1.png', 'artifact-8.png', 'mine.png'])
  })
})

it('writes one page that holds everything else', () => {
  write([])
  expect(readdirSync(join(root, 'report'))).toEqual(['index.html'])
  expect(readFileSync(join(root, 'report/index.html'), 'utf8')).toMatch(/^<!doctype html>/)
})
