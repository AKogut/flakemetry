import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { changelogEntry, differences } from '../publish-packages.mjs'
import { archiveName, publishedPackages } from '../published-packages.mjs'

const SCRIPT = new URL('../publish-packages.mjs', import.meta.url).pathname
const REPOSITORY = new URL('../..', import.meta.url).pathname

const STUB = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs')
const { basename, join } = require('node:path')
const tool = basename(process.argv[1])
const args = process.argv.slice(2)
const state = process.env.STUB_STATE
appendFileSync(join(state, 'calls'), JSON.stringify([tool, ...args]) + '\\n')
const known = (file) =>
  existsSync(join(state, file)) ? readFileSync(join(state, file), 'utf8').split('\\n') : []
const fail = (message) => {
  process.stderr.write(message)
  process.exit(1)
}
if (tool === 'npm' && args[0] === 'view') {
  if (known('npm-down').length > 0) fail('npm error code E500')
  if (!known('npm').includes(args[1])) fail('npm error code E404')
}
if (tool === 'npm' && args[0] === 'publish' && known('npm-refuses').some((part) => part && args[1].includes(part))) {
  const logs = args[args.indexOf('--logs-dir') + 1]
  writeFileSync(join(logs, 'debug-0.log'), known('npm-log').join('\\n'))
  fail('npm error code E403')
}
if (tool === 'gh' && args[1] === 'view' && !known('gh').includes(args[2])) fail('release not found')
`

describe('differences', () => {
  const declared = {
    name: '@flakemetry/sdk',
    version: '1.0.0',
    dependencies: { '@flakemetry/core': 'workspace:*', yaml: '^2.0.0' },
    scripts: { build: 'tsdown' },
  }

  it('accepts versions that packing filled in', () => {
    const packed = {
      ...declared,
      dependencies: { yaml: '^2.0.0', '@flakemetry/core': '1.0.0' },
      scripts: {},
    }
    assert.deepEqual(differences(declared, packed), [])
  })

  it('names what a build added', () => {
    const packed = {
      ...declared,
      version: '1.0.1',
      dependencies: { ...declared.dependencies, other: '1.0.0' },
      scripts: { postinstall: 'node other.js' },
      bin: { sdk: 'other.js' },
    }
    assert.deepEqual(differences(declared, packed), [
      'version',
      'bin',
      'dependencies',
      'scripts.postinstall',
    ])
  })
})

describe('changelogEntry', () => {
  const changelog = '# sdk\n\n## 1.1.0\n\n### Minor Changes\n\n- new\n\n## 1.0.0\n\n- first\n'

  it('takes the part of one version', () => {
    assert.equal(changelogEntry(changelog, '1.1.0'), '### Minor Changes\n\n- new')
    assert.equal(changelogEntry(changelog, '1.0.0'), '- first')
  })

  it('is empty for a version the changelog does not have', () => {
    assert.equal(changelogEntry(changelog, '2.0.0'), '')
  })
})

describe('the published packages of this repository', () => {
  it('come after the packages they depend on', () => {
    const names = publishedPackages(REPOSITORY).map(({ manifest }) => manifest.name)
    assert.ok(names.length >= 8)
    for (const { manifest } of publishedPackages(REPOSITORY)) {
      for (const dependency of Object.keys(manifest.dependencies ?? {})) {
        if (!names.includes(dependency)) continue
        assert.ok(
          names.indexOf(dependency) < names.indexOf(manifest.name),
          `${manifest.name} is published before ${dependency}`,
        )
      }
    }
  })

  it('have a changelog entry for their version, once they have one', () => {
    for (const { directory, manifest } of publishedPackages(REPOSITORY)) {
      if (manifest.version === '0.0.0') continue
      const changelog = readFileSync(join(directory, 'CHANGELOG.md'), 'utf8')
      assert.notEqual(changelogEntry(changelog, manifest.version), '', manifest.name)
    }
  })
})

describe('publish-packages', () => {
  let root
  let state
  let archives

  const manifests = [
    { name: '@x/cli', version: '2.0.0', dependencies: { '@x/sdk': 'workspace:*' } },
    { name: '@x/sdk', version: '1.1.0' },
    { name: '@x/internal', version: '1.0.0', private: true },
  ]

  const pack = (manifest) => {
    const directory = mkdtempSync(join(tmpdir(), 'pack-'))
    mkdirSync(join(directory, 'package'))
    writeFileSync(join(directory, 'package', 'package.json'), JSON.stringify(manifest))
    execFileSync('tar', [
      '-czf',
      join(archives, archiveName(manifest)),
      '-C',
      directory,
      'package/package.json',
    ])
    rmSync(directory, { recursive: true })
  }

  const publish = () => {
    const result = spawnSync(process.execPath, [SCRIPT, archives], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: [join(root, 'bin'), process.env.PATH].join(delimiter),
        STUB_STATE: state,
        GITHUB_SHA: 'c0ffee',
        GITHUB_STEP_SUMMARY: join(state, 'summary'),
      },
    })
    const file = join(state, 'calls')
    const calls = existsSync(file)
      ? readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : []
    return { ...result, calls }
  }

  const publishedIn = ({ calls }) =>
    calls
      .filter(([tool, command]) => tool === 'npm' && command === 'publish')
      .map(([, , file]) => file)
  const releasedIn = ({ calls }) =>
    calls
      .filter(([tool, , command]) => tool === 'gh' && command === 'create')
      .map(([, , , name]) => name)

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'publish-'))
    state = join(root, 'state')
    archives = join(root, 'archives')
    for (const directory of [state, archives, join(root, 'bin')]) mkdirSync(directory)
    for (const tool of ['npm', 'gh']) {
      writeFileSync(join(root, 'bin', tool), STUB)
      chmodSync(join(root, 'bin', tool), 0o755)
    }
    for (const manifest of manifests) {
      const directory = join(root, 'packages', manifest.name.slice(3))
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest))
      writeFileSync(join(directory, 'CHANGELOG.md'), `# x\n\n## ${manifest.version}\n\n- news\n`)
      if (!manifest.private) pack(manifest)
    }
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('publishes what npm does not have, dependencies first, and releases it', () => {
    const result = publish()
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(publishedIn(result), [
      join(archives, 'x-sdk-1.1.0.tgz'),
      join(archives, 'x-cli-2.0.0.tgz'),
    ])
    assert.deepEqual(releasedIn(result), ['@x/sdk@1.1.0', '@x/cli@2.0.0'])
    const release = result.calls.find((call) => call[2] === 'create')
    assert.deepEqual(release, [
      'gh',
      'release',
      'create',
      '@x/sdk@1.1.0',
      '--target',
      'c0ffee',
      '--title',
      '@x/sdk@1.1.0',
      '--latest=false',
      '--notes',
      '- news',
    ])
    assert.match(
      readFileSync(join(state, 'summary'), 'utf8'),
      /Published to npm[^]*@x\/cli@2\.0\.0/,
    )
  })

  it('does nothing when everything is out', () => {
    writeFileSync(join(state, 'npm'), '@x/sdk@1.1.0\n@x/cli@2.0.0')
    writeFileSync(join(state, 'gh'), '@x/sdk@1.1.0\n@x/cli@2.0.0')
    const result = publish()
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual([...publishedIn(result), ...releasedIn(result)], [])
  })

  it('finishes a run that stopped halfway', () => {
    writeFileSync(join(state, 'npm'), '@x/sdk@1.1.0')
    const result = publish()
    assert.deepEqual(publishedIn(result), [join(archives, 'x-cli-2.0.0.tgz')])
    assert.deepEqual(releasedIn(result), ['@x/sdk@1.1.0', '@x/cli@2.0.0'])
  })

  it('stops at the first package npm refuses', () => {
    writeFileSync(join(state, 'npm-refuses'), 'x-sdk')
    const result = publish()
    assert.equal(result.status, 1)
    assert.deepEqual(publishedIn(result), [join(archives, 'x-sdk-1.1.0.tgz')])
    assert.deepEqual(releasedIn(result), [])
  })

  it('says what npm answered to the trusted publisher', () => {
    writeFileSync(join(state, 'npm-refuses'), 'x-sdk')
    writeFileSync(
      join(state, 'npm-log'),
      '40 http fetch POST 404 https://registry.npmjs.org/-/npm/v1/oidc\n41 verbose oidc Failed token exchange request with body message: no publisher matches\n42 verbose stack Error: 404',
    )
    const { stderr } = publish()
    assert.match(
      stderr,
      /npm did not take @x\/sdk@1\.1\.0\. Trusted publishing: Failed token exchange request with body message: no publisher matches\n/,
    )
  })

  it('does not take an npm that is down for a missing version', () => {
    writeFileSync(join(state, 'npm-down'), 'yes')
    const result = publish()
    assert.equal(result.status, 1)
    assert.deepEqual(publishedIn(result), [])
  })

  it('publishes nothing when one archive differs from the repository', () => {
    pack({ ...manifests[0], scripts: { postinstall: 'node other.js' } })
    const result = publish()
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /@x\/cli@2\.0\.0 differs from the repository in scripts\.postinstall/,
    )
    assert.deepEqual(result.calls, [])
  })

  it('publishes nothing when one archive is missing', () => {
    rmSync(join(archives, 'x-cli-2.0.0.tgz'))
    const result = publish()
    assert.equal(result.status, 1)
    assert.match(result.stderr, /@x\/cli@2\.0\.0 was not packed/)
    assert.deepEqual(result.calls, [])
  })
})
