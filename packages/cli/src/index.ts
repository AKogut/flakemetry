import { Command } from 'commander'

import { allureCommand } from './commands/allure'
import { configCommand } from './commands/config'
import { discordCommand } from './commands/discord'
import { doctorCommand } from './commands/doctor'
import { flakyCommand } from './commands/flaky'
import { gateCommand } from './commands/gate'
import { importCommand } from './commands/import'
import { junitCommand } from './commands/junit'
import { quarantineCommand } from './commands/quarantine'
import { reportCommand } from './commands/report'
import { runCommand } from './commands/run'
import { uploadCommand } from './commands/upload'
import { xcresultCommand } from './commands/xcresult'
import {
  describeKeysWithoutEffect,
  findKeysWithoutEffect,
  resolveConfig,
  resolveToken,
  tryResolveConfig,
} from './config-loader'
import { printableLines } from './printable'
import type { CommandContext } from './registry'
import { CommandRegistry } from './registry'

export * from './commands/doctor'
export * from './commands/flaky'
export * from './commands/gate'
export * from './commands/import'
export * from './commands/junit'
export * from './commands/quarantine'
export * from './commands/run'
export * from './commands/upload'
export * from './config-loader'
export * from './registry'
export {
  allureCommand,
  configCommand,
  discordCommand,
  importCommand,
  junitCommand,
  reportCommand,
  uploadCommand,
  xcresultCommand,
}

declare const __CLI_VERSION__: string | undefined

export const CLI_VERSION = typeof __CLI_VERSION__ === 'string' ? __CLI_VERSION__ : '0.0.0-dev'

export const createDefaultRegistry = (): CommandRegistry =>
  new CommandRegistry()
    .add(configCommand)
    .add(runCommand)
    .add(uploadCommand)
    .add(junitCommand)
    .add(allureCommand)
    .add(xcresultCommand)
    .add(importCommand)
    .add(flakyCommand)
    .add(quarantineCommand)
    .add(gateCommand)
    .add(reportCommand)
    .add(discordCommand)
    .add(doctorCommand)

export const buildProgram = (
  cwd: string,
  env: Record<string, string | undefined>,
  registry: CommandRegistry = createDefaultRegistry(),
): Command => {
  const program = new Command()
  program.name('flakemetry').description('Flakemetry command line interface').version(CLI_VERSION)
  const context: CommandContext = {
    cwd,
    env,
    resolveConfig: () => resolveConfig(cwd, env),
    tryResolveConfig: () => tryResolveConfig(cwd, env),
    noticeKeysWithoutEffect: () => {
      const notice = describeKeysWithoutEffect(findKeysWithoutEffect(cwd))
      if (notice) process.stderr.write(`flakemetry: ${printableLines(notice)}\n`)
    },
    token: resolveToken(env),
  }
  registry.applyTo(program, context)
  return program
}
