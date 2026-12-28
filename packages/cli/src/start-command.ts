import type { ChildProcess } from 'node:child_process'
import { constants } from 'node:os'
import { isatty } from 'node:tty'

import { spawn } from 'cross-spawn'

const COMMAND_NOT_FOUND = 127
const COMMAND_NOT_EXECUTABLE = 126
const KILLED_BY_SIGNAL = 128
const STOP_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const
const TIME_TO_STOP_MS = 10_000

type StopSignal = (typeof STOP_SIGNALS)[number]

export interface StartOptions {
  env?: Record<string, string | undefined>
  onNotice: (message: string) => void
  onStop?: () => void
  timeToStopMs?: number
}

const whyNotStarted = (error: NodeJS.ErrnoException): string => {
  if (error.code === 'ENOENT') return 'command not found'
  if (error.code === 'EACCES') return 'permission denied'
  return error.message
}

const reachesTheCommandItself = (signal: StopSignal): boolean =>
  process.platform === 'win32' || (signal === 'SIGINT' && [0, 1, 2].some((fd) => isatty(fd)))

const passSignalsTo = (
  child: ChildProcess,
  { onNotice, onStop, timeToStopMs = TIME_TO_STOP_MS }: StartOptions,
  onUnstoppable: () => void,
): { received: () => StopSignal | null; stop: () => void } => {
  let first: StopSignal | null = null
  let timer: NodeJS.Timeout | undefined
  const kill = () => {
    const isKilled = child.kill('SIGKILL')
    onNotice(
      `flakemetry: the command did not stop within ${timeToStopMs / 1000} s of ${first}, ${isKilled ? 'so it was killed' : 'and could not be killed'}`,
    )
    if (!isKilled) onUnstoppable()
  }
  const onSignal = (signal: StopSignal) => {
    const isPassedOn = !reachesTheCommandItself(signal)
    if (isPassedOn) child.kill(signal)
    if (isPassedOn || first) timer ??= setTimeout(kill, timeToStopMs)
    first ??= signal
    onStop?.()
  }
  for (const signal of STOP_SIGNALS) process.on(signal, onSignal)
  return {
    received: () => first,
    stop: () => {
      clearTimeout(timer)
      for (const signal of STOP_SIGNALS) process.off(signal, onSignal)
    },
  }
}

const isFailedKill = (error: NodeJS.ErrnoException): boolean => error.syscall === 'kill'

export const startCommand = async (
  command: string,
  args: string[],
  options: StartOptions,
): Promise<number> => {
  try {
    return await new Promise<number>((done, fail) => {
      const child = spawn(command, args, { stdio: 'inherit', env: options.env })
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        signals.stop()
        const received = signals.received()
        if (received) done(KILLED_BY_SIGNAL + constants.signals[received])
        else done(signal ? 1 : (code ?? 1))
      }
      const signals = passSignalsTo(child, options, () => {
        child.unref()
        finish(null, null)
      })
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (isFailedKill(error)) return
        signals.stop()
        fail(error)
      })
      child.on('close', finish)
    })
  } catch (error) {
    const reason = error as NodeJS.ErrnoException
    options.onNotice(`flakemetry: could not start "${command}" — ${whyNotStarted(reason)}`)
    return reason.code === 'EACCES' ? COMMAND_NOT_EXECUTABLE : COMMAND_NOT_FOUND
  }
}
