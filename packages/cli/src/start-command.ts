import { spawn } from 'cross-spawn'

const COMMAND_NOT_FOUND = 127
const COMMAND_NOT_EXECUTABLE = 126

export interface StartOptions {
  env?: Record<string, string | undefined>
  onNotice: (message: string) => void
}

const whyNotStarted = (error: NodeJS.ErrnoException): string => {
  if (error.code === 'ENOENT') return 'command not found'
  if (error.code === 'EACCES') return 'permission denied'
  return error.message
}

export const startCommand = async (
  command: string,
  args: string[],
  { env, onNotice }: StartOptions,
): Promise<number> => {
  try {
    return await new Promise<number>((done, fail) => {
      const child = spawn(command, args, { stdio: 'inherit', env })
      child.on('error', fail)
      child.on('close', (code, signal) => done(signal ? 1 : (code ?? 1)))
    })
  } catch (error) {
    const reason = error as NodeJS.ErrnoException
    onNotice(`flakemetry: could not start "${command}" — ${whyNotStarted(reason)}`)
    return reason.code === 'EACCES' ? COMMAND_NOT_EXECUTABLE : COMMAND_NOT_FOUND
  }
}
