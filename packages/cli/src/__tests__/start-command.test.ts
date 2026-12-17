import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startCommand } from '../start-command'

const onWindows = process.platform === 'win32'

describe('startCommand', () => {
  let directory: string
  const onNotice = vi.fn()

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'flakemetry-start-'))
    onNotice.mockReset()
  })

  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  const shim = (exitCode: number): { command: string; received: () => unknown } => {
    const script = join(directory, 'tool.mjs')
    const output = join(directory, 'received.json')
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(output)}, JSON.stringify({ args: process.argv.slice(2), seen: process.env.SEEN }))
process.exitCode = ${exitCode}
`,
    )
    const command = join(directory, 'tool')
    if (onWindows) writeFileSync(`${command}.cmd`, `@"${process.execPath}" "${script}" %*\r\n`)
    else {
      writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
      chmodSync(command, 0o755)
    }
    return { command, received: () => JSON.parse(readFileSync(output, 'utf8')) }
  }

  it('starts a shim, as npx and pnpm are, with its arguments, environment and exit code', async () => {
    const { command, received } = shim(3)
    const args = ['test', '--grep', 'adds & removes', '100%', 'say "hi"']

    const exitCode = await startCommand(command, args, {
      env: { ...process.env, SEEN: 'yes' },
      onNotice,
    })

    expect(exitCode).toBe(3)
    expect(received()).toEqual({ args, seen: 'yes' })
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('names a command that does not exist', async () => {
    expect(await startCommand('no-such-command', ['test'], { onNotice })).toBe(127)
    expect(onNotice.mock.calls).toEqual([
      ['flakemetry: could not start "no-such-command" — command not found'],
    ])
  })

  it.skipIf(onWindows)('names a file that may not be executed', async () => {
    const file = join(directory, 'notes.txt')
    writeFileSync(file, 'not a program', { mode: 0o644 })

    expect(await startCommand(file, [], { onNotice })).toBe(126)
    expect(onNotice.mock.calls).toEqual([
      [`flakemetry: could not start "${file}" — permission denied`],
    ])
  })

  it('says why when the arguments cannot be passed on', async () => {
    expect(await startCommand('node', ['a\0b'], { onNotice })).toBe(127)
    expect(onNotice.mock.calls[0]?.[0]).toMatch(
      /^flakemetry: could not start "node" — .*null bytes/,
    )
  })
})
