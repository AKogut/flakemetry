import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
    const refuse = (reason: object) => (): never => {
      throw Object.assign(new Error('it is not yours'), reason)
    }
    const whyMissing = (reason: object) =>
      write([png], { checkArtifact: refuse(reason) })![0]!.missing
    expect(whyMissing({})).toBe('it is not yours')
    expect(whyMissing({ code: 'EACCES' })).toBe('the file could not be copied')
    expect(whyMissing({ code: 'ENOENT' })).toBe('the file is not there')
    expect(write([png], { artifacts: false })![0]!.missing).toBe('it was not copied')
    expect(existsSync(join(root, 'report/artifacts'))).toBe(false)
  })

  it('lose their secrets when they are text, and stay out when nobody can read them', () => {
    writeFileSync(join(root, 'context.md'), 'login failed for bob@corp.com, token=abcdef123456')
    writeFileSync(join(root, 'raw.txt'), Buffer.from([0xff, 0xfe, 0x41, 0x00]))
    const [context, raw] = write([
      { name: 'error-context', contentType: 'text/markdown', path: 'context.md' },
      { name: 'raw', contentType: 'text/plain', path: 'raw.txt' },
    ])!
    const text = readFileSync(join(root, 'report', context!.href!), 'utf8')
    expect(text).toContain('login failed for')
    expect(text).not.toMatch(/corp\.com|abcdef123456/)
    expect(raw!.missing).toBe('it is not UTF-8 text')
  })

  it('are never written or removed through a link', () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'artifact-7.png'), 'mine')
    write([png])
    const folder = join(root, 'report/artifacts')
    rmSync(join(folder, 'artifact-1.png'))
    symlinkSync(join(outside, 'artifact-7.png'), join(folder, 'artifact-1.png'))
    rmSync(join(root, 'report/index.html'))
    symlinkSync(join(outside, 'artifact-7.png'), join(root, 'report/index.html'))
    write([png])
    expect(readFileSync(join(outside, 'artifact-7.png'), 'utf8')).toBe('mine')
    expect(readFileSync(join(folder, 'artifact-1.png'), 'utf8')).toBe('png')

    rmSync(folder, { recursive: true })
    symlinkSync(outside, folder)
    expect(() => write([png])).toThrow('is a link to another place')
    expect(readdirSync(outside)).toEqual(['artifact-7.png'])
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
