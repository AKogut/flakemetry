import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { archiveName, publishedPackages } from './published-packages.mjs'

const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall']
const TRUSTED_PUBLISHING_LINE = /^\d+ verbose oidc (.+)$/
const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies']

const sameKeys = (left = {}, right = {}) =>
  JSON.stringify(Object.keys(left).sort()) === JSON.stringify(Object.keys(right).sort())

export const differences = (declared, packed) => [
  ...['name', 'version'].filter((field) => declared[field] !== packed[field]),
  ...['bin', 'repository'].filter(
    (field) => JSON.stringify(declared[field]) !== JSON.stringify(packed[field]),
  ),
  ...DEPENDENCY_FIELDS.filter((field) => !sameKeys(declared[field], packed[field])),
  ...INSTALL_SCRIPTS.filter((name) => declared.scripts?.[name] !== packed.scripts?.[name]).map(
    (name) => `scripts.${name}`,
  ),
]

export const changelogEntry = (changelog, version) => {
  const lines = changelog.split('\n')
  const start = lines.indexOf(`## ${version}`)
  if (start === -1) return ''
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith('## '))
  return lines
    .slice(start + 1, length === -1 ? undefined : start + 1 + length)
    .join('\n')
    .trim()
}

const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  })

const answers = (command, args, missing) => {
  try {
    run(command, args)
    return true
  } catch (error) {
    if (missing.test(`${error.stdout}${error.stderr}`)) return false
    throw new Error(`${command} ${args.join(' ')} failed: ${error.stderr || error.message}`, {
      cause: error,
    })
  }
}

const packedManifest = (archive) =>
  JSON.parse(run('tar', ['-xzOf', archive, 'package/package.json']))

const trustedPublishingNotes = (logs) =>
  readdirSync(logs)
    .flatMap((file) => readFileSync(join(logs, file), 'utf8').split('\n'))
    .flatMap((line) => TRUSTED_PUBLISHING_LINE.exec(line)?.[1] ?? [])

const publish = (archive, release) => {
  const logs = mkdtempSync(join(tmpdir(), 'npm-logs-'))
  const options = ['--access', 'public', '--ignore-scripts', '--logs-dir', logs]
  try {
    run('npm', ['publish', archive, ...options], { stdio: ['ignore', 'inherit', 'inherit'] })
  } catch (error) {
    const notes = trustedPublishingNotes(logs).join('. ') || 'npm says nothing about it'
    throw new Error(`npm did not take ${release}. Trusted publishing: ${notes}`, { cause: error })
  } finally {
    rmSync(logs, { recursive: true, force: true })
  }
}

const main = () => {
  const archives = resolve(process.argv[2])
  const commit = process.env.GITHUB_SHA
  const packages = publishedPackages(process.cwd()).map(({ directory, manifest }) => ({
    directory,
    manifest,
    archive: join(archives, archiveName(manifest)),
    release: `${manifest.name}@${manifest.version}`,
  }))

  for (const { archive, manifest, release } of packages) {
    if (!existsSync(archive)) throw new Error(`${release} was not packed`)
    const changed = differences(manifest, packedManifest(archive))
    if (changed.length > 0) {
      throw new Error(
        `the archive of ${release} differs from the repository in ${changed.join(', ')}`,
      )
    }
  }

  const published = []
  for (const { archive, release } of packages) {
    if (answers('npm', ['view', release, 'version'], /E404/)) continue
    publish(archive, release)
    published.push(release)
  }

  const released = []
  for (const { directory, manifest, release } of packages) {
    if (answers('gh', ['release', 'view', release, '--json', 'tagName'], /release not found/)) {
      continue
    }
    const changelog = readFileSync(join(directory, 'CHANGELOG.md'), 'utf8')
    run('gh', [
      ...['release', 'create', release, '--target', commit, '--title', release, '--latest=false'],
      ...['--notes', changelogEntry(changelog, manifest.version)],
      ...(manifest.version.includes('-') ? ['--prerelease'] : []),
    ])
    released.push(release)
  }

  const summary = (title, names) =>
    names.length > 0 ? [`### ${title}`, '', ...names.map((name) => `- \`${name}\``), ''] : []
  const lines = [...summary('Published to npm', published), ...summary('Released', released)]
  process.stderr.write(
    lines.length > 0 ? `${lines.join('\n')}\n` : 'Every package is already published.\n',
  )
  if (process.env.GITHUB_STEP_SUMMARY && lines.length > 0) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
