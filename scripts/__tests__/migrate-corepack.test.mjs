import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'

const COREPACK = resolve(import.meta.dirname, '../../deploy/migrate/corepack')
const COMMANDS = join('node_modules', '.bin')
const root = mkdtempSync(join(tmpdir(), 'flakemetry-corepack-'))

mkdirSync(join(root, COMMANDS), { recursive: true })
writeFileSync(join(root, COMMANDS, 'prisma'), '#!/bin/sh\nprintf "[%s]" "$@"\nexit 7\n', {
  mode: 0o755,
})

const corepack = (...args) => {
  const { status, stdout, stderr } = spawnSync('sh', [COREPACK, ...args], {
    cwd: root,
    encoding: 'utf8',
  })
  return { status, stdout, stderr }
}

describe('the corepack of the migrate image', () => {
  after(() => rmSync(root, { recursive: true }))

  it('runs a command of the package, with its arguments and its exit code', () => {
    const { status, stdout } = corepack('pnpm', 'exec', 'prisma', 'migrate', 'deploy', 'a b')
    assert.equal(stdout, '[migrate][deploy][a b]')
    assert.equal(status, 7)
  })

  for (const args of [[], ['pnpm'], ['pnpm', 'exec'], ['pnpm', 'install'], ['yarn', 'exec', 'x']]) {
    it(`says that there is no package manager for "corepack ${args.join(' ')}"`, () => {
      const { status, stdout, stderr } = corepack(...args)
      assert.equal(status, 1)
      assert.equal(stdout, '')
      assert.match(stderr, /has no package manager/)
    })
  }
})
