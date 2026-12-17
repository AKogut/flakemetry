import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { gitRepository, planRelease, releaseNotes } from '../product-release.mjs'

const SCRIPT = new URL('../product-release.mjs', import.meta.url).pathname
const DAY = new Date('2026-12-17T09:00:00Z')

const history = ['a', 'b', 'c', 'd']
const isAncestor = (ancestor, commit) => history.indexOf(ancestor) <= history.indexOf(commit)

const plan = (overrides) =>
  planRelease({
    commit: 'd',
    tags: [{ name: 'v2026.12.16', commit: 'b' }],
    day: DAY,
    requested: false,
    isAncestor,
    versionsAt: () => new Map([['@flakemetry/sdk', '1.0.0']]),
    ...overrides,
  })

const bumpedAt = (bumped) => (commit) =>
  new Map([
    ['@flakemetry/sdk', isAncestor(bumped, commit) ? '1.1.0' : '1.0.0'],
    ['@flakemetry/cli', '1.2.0'],
  ])

describe('planRelease', () => {
  it('releases a commit that changed the version of a package', () => {
    assert.deepEqual(plan({ versionsAt: bumpedAt('d') }), {
      tag: 'v2026.12.17',
      previous: 'v2026.12.16',
      packages: [{ name: '@flakemetry/sdk', version: '1.1.0' }],
    })
  })

  it('still releases a version bump whose own run made no release', () => {
    assert.equal(plan({ versionsAt: bumpedAt('c') }).tag, 'v2026.12.17')
  })

  it('makes nothing on its own when no package version changed', () => {
    assert.match(plan().skipped, /no package version changed since v2026\.12\.16/)
  })

  it('releases the platform alone when asked to', () => {
    assert.deepEqual(plan({ requested: true }), {
      tag: 'v2026.12.17',
      previous: 'v2026.12.16',
      packages: [],
    })
  })

  it('keeps the release a commit already has', () => {
    const tags = [
      { name: 'v2026.12.16', commit: 'b' },
      { name: 'v2026.12.16.2', commit: 'd' },
    ]
    const again = plan({ tags, versionsAt: bumpedAt('c') })
    assert.equal(again.tag, 'v2026.12.16.2')
    assert.equal(again.previous, 'v2026.12.16')
  })

  it('finishes an older release after a newer one was made', () => {
    const tags = [
      { name: 'v2026.12.16', commit: 'b' },
      { name: 'v2026.12.16.2', commit: 'd' },
    ]
    assert.equal(plan({ tags, commit: 'b' }).tag, 'v2026.12.16')
  })

  it('refuses a commit the newest release already contains', () => {
    assert.match(
      plan({ commit: 'a', requested: true, versionsAt: bumpedAt('a') }).skipped,
      /not ahead of v2026\.12\.16/,
    )
  })

  it('counts up within a day and orders ten after nine', () => {
    const tags = [
      { name: 'v2026.12.17.9', commit: 'b' },
      { name: 'v2026.12.17.10', commit: 'c' },
      { name: 'v2026.12.17', commit: 'a' },
      { name: 'v2026.12.17.2', commit: 'a' },
    ]
    const next = plan({ tags, requested: true })
    assert.equal(next.previous, 'v2026.12.17.10')
    assert.equal(next.tag, 'v2026.12.17.3')
  })

  it('ignores tags that are not product releases', () => {
    const tags = [
      { name: 'v1', commit: 'd' },
      { name: '@flakemetry/sdk@1.0.0', commit: 'd' },
      { name: 'v2026.12.16', commit: 'b' },
    ]
    assert.match(plan({ tags }).skipped, /v2026\.12\.16/)
  })
})

describe('releaseNotes', () => {
  const notes = (packages) =>
    releaseNotes({ tag: 'v2026.12.17', packages, commit: 'abc', repository: 'o/r' })

  it('links each package to its own release', () => {
    assert.match(
      notes([{ name: '@flakemetry/sdk', version: '1.1.0' }]),
      /\| \[`@flakemetry\/sdk`\]\(https:\/\/github\.com\/o\/r\/releases\/tag\/%40flakemetry%2Fsdk%401\.1\.0\) \| 1\.1\.0 \|/,
    )
  })

  it('says so when no package changed', () => {
    assert.match(notes([]), /No package changed/)
    assert.doesNotMatch(notes([]), /\| Package \|/)
  })
})

describe('the script in a repository', () => {
  let root
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()

  const commit = (manifests, message) => {
    for (const [file, manifest] of Object.entries(manifests)) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), JSON.stringify(manifest))
    }
    git('add', '.')
    git('commit', '--allow-empty', '-m', message)
    return git('rev-parse', 'HEAD')
  }

  const run = (...args) =>
    execFileSync(process.execPath, [SCRIPT, '--notes', join(root, '.git/notes.md'), ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REPOSITORY: 'o/r' },
      stdio: ['ignore', 'pipe', 'ignore'],
    })

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'product-release-'))
    git('init', '-b', 'main')
  })

  after(() => rmSync(root, { recursive: true, force: true }))

  it('follows versions, annotated tags and a repeated run', () => {
    commit(
      {
        'packages/sdk/package.json': { name: 'sdk', version: '1.0.0' },
        'packages/db/package.json': { name: 'db', version: '0.0.1', private: true },
        'packages/new/package.json': { name: 'new', version: '0.0.0' },
        'packages/sdk/fixtures/package.json': { name: 'fixture', version: '9.0.0' },
      },
      'first',
    )
    git('tag', '-a', 'v2026.12.01', '-m', 'release')

    const platform = commit(
      { 'packages/db/package.json': { name: 'db', version: '0.0.2', private: true } },
      'a fix in the platform',
    )
    assert.equal(run('--commit', platform), '')
    assert.match(
      run('--commit', platform, '--requested'),
      /^tag=v\d{4}\.\d{2}\.\d{2}\nprevious=v2026\.12\.01\nday=\d{4}-\d{2}-\d{2}\n$/,
    )

    const bump = commit(
      { 'packages/sdk/package.json': { name: 'sdk', version: '1.1.0' } },
      'chore: version packages',
    )
    const first = run('--commit', bump)
    assert.match(first, /^tag=v/)
    assert.match(readFileSync(join(root, '.git/notes.md'), 'utf8'), /\[`sdk`\].*1\.1\.0/)

    git('tag', /^tag=(.*)$/m.exec(first)[1], bump)
    assert.equal(run('--commit', bump), first)
    assert.throws(() => run('--commit', platform, '--requested'))
    assert.deepEqual([...gitRepository(root).versionsAt(bump)], [['sdk', '1.1.0']])
  })
})
