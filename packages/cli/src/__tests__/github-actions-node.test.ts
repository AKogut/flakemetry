import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const actions = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.github/actions')

const runStep = (action: string, path: string, env: Record<string, string>) => {
  const folder = join(actions, action)
  const { runs } = parse(readFileSync(join(folder, 'action.yml'), 'utf8')) as {
    runs: { steps: { run: string }[] }
  }
  const { status, stdout } = spawnSync(
    '/bin/bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', '-c', runs.steps[0]!.run],
    { encoding: 'utf8', env: { ...env, PATH: path, GITHUB_ACTION_PATH: folder } },
  )
  return { status, lines: stdout.trimEnd().split('\n') }
}

const withoutNode = mkdtempSync(join(tmpdir(), 'flakemetry-no-node-'))
const withNode = dirname(process.execPath)

describe('an action on a runner without Node.js', () => {
  const upload = 'flakemetry: skipped — the upload needs Node.js 18 or later on the runner'
  const gate =
    '::error title=Flakemetry — nothing was gated::the gate needs Node.js 18 or later on the runner'
  const comment = 'flakemetry: skipped — the comment needs Node.js 18 or later on the runner'

  it.each([
    ['flakemetry', { FLAKEMETRY_FAIL_ON_ERROR: 'false' }, 0, upload],
    ['flakemetry', { FLAKEMETRY_FAIL_ON_ERROR: '' }, 0, upload],
    ['flakemetry', { FLAKEMETRY_FAIL_ON_ERROR: 'true' }, 1, upload],
    ['flakemetry', { FLAKEMETRY_FAIL_ON_ERROR: 'True' }, 1, upload],
    ['flakemetry', { FLAKEMETRY_FAIL_ON_ERROR: '1' }, 1, upload],
    ['flakemetry-gate', { FLAKEMETRY_FAIL_ON_GATE: 'true' }, 1, gate],
    ['flakemetry-gate', { FLAKEMETRY_FAIL_ON_GATE: '' }, 1, gate],
    ['flakemetry-gate', { FLAKEMETRY_FAIL_ON_GATE: 'false' }, 0, gate],
    ['flakemetry-pr-comment', {}, 0, comment],
  ])('%s with %j ends with %i and names Node.js', (action, env, status, line) => {
    expect(runStep(action, withoutNode, env)).toEqual({ status, lines: [line] })
  })
})

describe('an action on a runner with Node.js', () => {
  it.each([
    ['flakemetry', { FLAKEMETRY_FAIL_ON_ERROR: 'false' }, 0],
    ['flakemetry', { FLAKEMETRY_FAIL_ON_ERROR: 'true' }, 1],
    ['flakemetry-gate', { FLAKEMETRY_FAIL_ON_GATE: 'true', FLAKEMETRY_STRICTNESS: 'nwe' }, 1],
    ['flakemetry-gate', { FLAKEMETRY_FAIL_ON_GATE: 'true' }, 0],
  ])('%s with %j keeps the exit code of its script, %i', (action, env, status) => {
    const ended = runStep(action, withNode, env)

    expect(ended.status).toBe(status)
    expect(ended.lines.join('\n')).not.toContain('Node.js')
  })
})
