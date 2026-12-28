import { ChildProcess } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startCommand } from '../start-command'

const onWindows = process.platform === 'win32'

const terminal = vi.hoisted(() => ({ isAttached: false }))
vi.mock('node:tty', () => ({ isatty: () => terminal.isAttached }))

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

  describe('when it is told to stop', () => {
    const got = () => readFileSync(join(directory, 'got.txt'), 'utf8')
    const pid = () => Number(readFileSync(join(directory, 'pid.txt'), 'utf8'))

    const started = async (timeToStopMs: number) => {
      const script = join(directory, 'stubborn.cjs')
      writeFileSync(
        script,
        `const { appendFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const got = join(__dirname, 'got.txt')
writeFileSync(got, '')
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => appendFileSync(got, signal + ' '))
}
setTimeout(() => process.exit(0), 15_000)
writeFileSync(join(__dirname, 'pid.txt'), String(process.pid))
`,
      )
      const exitCode = startCommand(process.execPath, [script], { onNotice, timeToStopMs })
      await vi.waitFor(() => expect(pid()).toBeGreaterThan(0), { timeout: 10_000 })
      return { exitCode }
    }

    const receive = (...signals: NodeJS.Signals[]) => {
      for (const signal of signals) process.emit(signal, signal)
    }

    afterEach(() => {
      terminal.isAttached = false
      vi.restoreAllMocks()
    })

    it('kills a command that ignores it, and leaves no listener behind', async () => {
      const before = process.listenerCount('SIGTERM')
      const { exitCode } = await started(100)
      receive('SIGTERM', 'SIGTERM')

      expect(await exitCode).toBe(143)
      expect(onNotice.mock.calls).toEqual([
        ['flakemetry: the command did not stop within 0.1 s of SIGTERM, so it was killed'],
      ])
      expect(process.listenerCount('SIGTERM')).toBe(before)
    })

    it.skipIf(onWindows)('leaves Ctrl+C in a terminal to the command', async () => {
      terminal.isAttached = true
      const { exitCode } = await started(500)
      receive('SIGINT')
      await new Promise((resolve) => setTimeout(resolve, 900))

      expect(got()).toBe('')
      expect(onNotice).not.toHaveBeenCalled()

      receive('SIGTERM')
      expect(await exitCode).toBe(130)
      expect(got()).toBe('SIGTERM ')
    })

    it('does not wait for a command that cannot be killed', async () => {
      const { exitCode } = await started(100)
      const kill = vi.spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (
        this: ChildProcess,
      ) {
        this.emit('error', Object.assign(new Error('kill EPERM'), { syscall: 'kill' }))
        return false
      })
      receive('SIGTERM', 'SIGTERM')

      expect(await exitCode).toBe(143)
      expect(onNotice.mock.calls).toEqual([
        ['flakemetry: the command did not stop within 0.1 s of SIGTERM, and could not be killed'],
      ])
      kill.mockRestore()
      process.kill(pid(), 'SIGKILL')
    })
  })
})
