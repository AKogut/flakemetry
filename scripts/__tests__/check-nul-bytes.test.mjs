import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { findNulBytes } from '../check-nul-bytes.mjs'

const SCRIPT = fileURLToPath(new URL('../check-nul-bytes.mjs', import.meta.url))

describe('the check for NUL bytes', () => {
  let root

  const track = (file, content) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), content)
    execFileSync('git', ['add', '--', file], { cwd: root })
  }

  const runCheck = () => {
    const script = join(root, 'scripts/check-nul-bytes.mjs')
    mkdirSync(dirname(script), { recursive: true })
    copyFileSync(SCRIPT, script)
    return spawnSync(process.execPath, [script], { encoding: 'utf8' })
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'nul-bytes-'))
    execFileSync('git', ['init', '--quiet'], { cwd: root })
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('names the file and the line', () => {
    track('src/key.ts', "const a = 1\n\nexport const key = ['a'].join('\0')\n")
    track('a name with ї and spaces.yml', 'a: \0\n')

    assert.deepEqual(findNulBytes(root), [
      { file: 'a name with ї and spaces.yml', line: 1 },
      { file: 'src/key.ts', line: 3 },
    ])
  })

  it('accepts the escape, a picture, and files that git does not track', () => {
    track('src/key.ts', "export const key = ['a'].join('\\0')\n")
    track('docs/Logo.PNG', 'PNG\0')
    writeFileSync(join(root, 'notes.txt'), '\0')

    assert.deepEqual(findNulBytes(root), [])
  })

  it('fails the step, and passes it once the byte is gone', () => {
    track('src/key.ts', "export const key = '\0'\n")
    const failed = runCheck()
    assert.equal(failed.status, 1)
    assert.match(failed.stderr, /^src\/key\.ts:1 holds a NUL byte/)

    track('src/key.ts', "export const key = '\\0'\n")
    assert.equal(runCheck().status, 0)
  })
})
