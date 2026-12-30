import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { describe, it } from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const AFTER_PUBLISHING = 'packages/pytest-flakemetry/RELEASING.md'
const BY_NAME = /\b(?:install|add)\s(?:.*[\s'"])?pytest-flakemetry\b.*/g
const FROM_THE_REPOSITORY =
  'pip install "git+https://github.com/AKogut/flakemetry@main#subdirectory=packages/pytest-flakemetry"'

const pages = execFileSync('git', ['ls-files', '*.md'], { cwd: root, encoding: 'utf8' })
  .trim()
  .split('\n')
  .filter((file) => basename(file) !== 'CHANGELOG.md' && file !== AFTER_PUBLISHING)
  .map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }))

describe('the pytest plugin in the documentation', () => {
  it('is never installed by its name. Delete this test once pytest-flakemetry is on PyPI', () => {
    const byName = pages.flatMap(({ file, text }) =>
      [...text.matchAll(BY_NAME)].map(([command]) => `${file}: ${command}`),
    )

    assert.deepEqual(byName, [])
  })

  for (const file of ['apps/docs/guide/reporters.md', 'packages/pytest-flakemetry/README.md']) {
    it(`is installed from this repository in ${file}, until it is on PyPI`, () => {
      assert.ok(pages.find((page) => page.file === file)?.text.includes(FROM_THE_REPOSITORY))
    })
  }
})
