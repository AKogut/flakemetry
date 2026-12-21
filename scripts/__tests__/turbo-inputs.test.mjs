import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, matchesGlob, resolve } from 'node:path'
import { describe, it } from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const ROOT_INPUT = '$TURBO_ROOT$/'
const TEST_FILE = '{apps,packages}/*/src/**/__tests__/**/*.test.ts'
const TO_THE_ROOT = /'(?:\.\.\/){3}\.\.(?:\/[^']*)?'/
const PATH = /'(?:(?:\.\.\/){4})?([\w.@-][\w./@-]*)'/g

const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
  .trim()
  .split('\n')

const filesAt = (path) => tracked.filter((file) => file === path || file.startsWith(`${path}/`))

const inputsOf = (workspace) => {
  const file = join(root, workspace, 'turbo.json')
  if (!existsSync(file)) return []
  const { tasks } = JSON.parse(readFileSync(file, 'utf8'))
  return (tasks.test?.inputs ?? [])
    .filter((input) => input.startsWith(ROOT_INPUT))
    .map((input) => input.slice(ROOT_INPUT.length))
}

const readers = tracked
  .filter((file) => matchesGlob(file, TEST_FILE))
  .map((file) => ({
    file,
    workspace: file.split('/').slice(0, 2).join('/'),
    source: readFileSync(join(root, file), 'utf8'),
  }))
  .filter(({ source }) => TO_THE_ROOT.test(source))
  .map(({ file, workspace, source }) => ({
    file,
    workspace,
    paths: [...new Set([...source.matchAll(PATH)].map(([, path]) => path))].filter(
      (path) => filesAt(path).length > 0 && !`${path}/`.startsWith(`${workspace}/`),
    ),
  }))

describe('a test that reads files outside its package', () => {
  it('is found', () => {
    const workspaces = new Set(readers.map(({ workspace }) => workspace))
    for (const workspace of ['apps/api', 'apps/worker', 'packages/cli', 'packages/plugin-host']) {
      assert.ok(workspaces.has(workspace), workspace)
    }
  })

  for (const { file, workspace, paths } of readers) {
    it(`runs again when they change: ${file}`, () => {
      const inputs = inputsOf(workspace)
      const undeclared = paths.filter(
        (path) => !filesAt(path).some((name) => inputs.some((input) => matchesGlob(name, input))),
      )
      assert.deepEqual(undeclared, [], `name them in the test inputs of ${workspace}/turbo.json`)
    })
  }
})
