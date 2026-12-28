import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildProgram } from '../index'

describe('the command line of flakemetry run', () => {
  let directory: string
  let tool: string
  let received: string

  beforeEach(() => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    directory = mkdtempSync(join(tmpdir(), 'flakemetry-line-'))
    tool = join(directory, 'tool.cjs')
    received = join(directory, 'received.json')
    writeFileSync(
      tool,
      `require('node:fs').writeFileSync(${JSON.stringify(received)}, JSON.stringify(process.argv.slice(2)))`,
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = undefined
    rmSync(directory, { recursive: true, force: true })
  })

  const run = async (...line: string[]) => {
    const program = buildProgram(directory, {})
    await program.parseAsync([process.execPath, 'flakemetry', 'run', ...line])
    expect(process.exitCode).toBe(0)
    return JSON.parse(readFileSync(received, 'utf8')) as string[]
  }

  it.each([
    { name: 'its own separator', args: ['test', '--', '--grep', 'foo'] },
    { name: 'two separators', args: ['a', '--', 'b', '--', 'c'] },
    { name: 'a separator first and last', args: ['--', 'a', '--'] },
    { name: 'options that run has too', args: ['--file', 'x', '--token', 'y', '--help'] },
    { name: 'an empty argument', args: ['--grep', '', 'x'] },
  ])('gives a command after -- $name unchanged', async ({ args }) => {
    expect(await run('--', process.execPath, tool, ...args)).toEqual(args)
  })

  it('takes its own options before the --', async () => {
    const file = join(directory, 'results.json')
    const args = ['--file', 'theirs', '--', '--grep', 'foo']

    expect(await run('--file', file, '--', process.execPath, tool, ...args)).toEqual(args)
  })

  it.each([
    { args: ['test', '--', '--grep', 'foo'] },
    { args: ['--filter', 'web', 'test', '--', '--grep', 'foo', '--', 'bar'] },
    { args: ['test', '--reporter=dot'] },
  ])('gives a command without a leading -- its arguments unchanged: $args', async ({ args }) => {
    expect(await run(process.execPath, tool, ...args)).toEqual(args)
  })

  it('still finds its own options after a command without a leading --', async () => {
    const file = join(directory, 'results.json')

    expect(await run(process.execPath, tool, 'test', '--file', file, '--', '--file')).toEqual([
      'test',
      '--',
      '--file',
    ])
  })
})
