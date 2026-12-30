import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const PRODUCT_TAG = /^v(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d+))?$/
const WORKSPACE_MANIFEST = /^(?:packages|apps)\/[^/]+\/package\.json$/
const NEVER_VERSIONED = '0.0.0'

const releaseOrder = (name) => {
  const [, year, month, day, count] = PRODUCT_TAG.exec(name)
  return [year, month, day, count ?? 1].map(Number)
}

const newestFirst = (a, b) => {
  const left = releaseOrder(a.name)
  const right = releaseOrder(b.name)
  const position = left.findIndex((part, index) => part !== right[index])
  return position === -1 ? 0 : right[position] - left[position]
}

export const productReleases = (tags) =>
  tags.filter(({ name }) => PRODUCT_TAG.test(name)).sort(newestFirst)

const freeName = (day, taken) => {
  const base = `v${day.toISOString().slice(0, 10).replaceAll('-', '.')}`
  let name = base
  for (let count = 2; taken.has(name); count += 1) name = `${base}.${count}`
  return name
}

export const planRelease = ({ commit, tags, day, requested, isAncestor, versionsAt }) => {
  const releases = productReleases(tags)
  const existing = releases.find((release) => release.commit === commit)
  const others = releases.filter((release) => release.commit !== commit)
  const previous = others.find((release) => isAncestor(release.commit, commit))

  if (!existing && others.length > 0 && previous !== others[0]) {
    return { skipped: `${commit} is not ahead of ${others[0].name}, the newest release` }
  }

  const before = previous ? versionsAt(previous.commit) : new Map()
  const packages = [...versionsAt(commit)]
    .filter(([name, version]) => before.get(name) !== version)
    .map(([name, version]) => ({ name, version }))

  if (!existing && !requested && packages.length === 0) {
    return { skipped: `no package version changed since ${previous?.name ?? 'the start'}` }
  }

  return {
    tag: existing?.name ?? freeName(day, new Set(tags.map(({ name }) => name))),
    previous: previous?.name,
    packages,
  }
}

export const releaseNotes = ({ tag, packages, commit, repository }) => {
  const url = (name, version) =>
    `https://github.com/${repository}/releases/tag/${encodeURIComponent(`${name}@${version}`)}`
  const changed = [
    '| Package | Version |',
    '| --- | --- |',
    ...packages.map(({ name, version }) => `| [\`${name}\`](${url(name, version)}) | ${version} |`),
    '',
    "Each package's release holds its changelog.",
  ]
  return [
    '## Packages',
    '',
    ...(packages.length > 0 ? changed : ['No package changed. This release is the platform only.']),
    '',
    '## Images',
    '',
    `\`ghcr.io/akogut/flakemetry-{api,worker,web,migrate}:${tag}\`, built from ${commit}.`,
    '',
  ].join('\n')
}

export const gitRepository = (cwd) => {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  return {
    head: () => git('rev-parse', 'HEAD').trim(),
    tags: () =>
      git('for-each-ref', '--format=%(refname:strip=2) %(objectname) %(*objectname)', 'refs/tags')
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [name, object, target] = line.split(' ')
          return { name, commit: target || object }
        }),
    isAncestor: (ancestor, commit) => git('merge-base', commit, ancestor).trim() === ancestor,
    versionsAt: (commit) =>
      new Map(
        git('ls-tree', '-r', '--name-only', commit, 'packages', 'apps')
          .split('\n')
          .filter((file) => WORKSPACE_MANIFEST.test(file))
          .map((file) => JSON.parse(git('show', `${commit}:${file}`)))
          .filter((manifest) => !manifest.private && manifest.version !== NEVER_VERSIONED)
          .map((manifest) => [manifest.name, manifest.version]),
      ),
  }
}

const main = () => {
  const { values } = parseArgs({
    options: {
      commit: { type: 'string' },
      notes: { type: 'string' },
      requested: { type: 'boolean', default: false },
    },
  })
  const { commit, notes, requested } = values
  const repository = gitRepository(process.cwd())
  const plan = planRelease({
    commit,
    requested,
    day: new Date(),
    tags: repository.tags(),
    isAncestor: repository.isAncestor,
    versionsAt: repository.versionsAt,
  })
  if (plan.skipped) {
    process.stderr.write(`No product release: ${plan.skipped}.\n`)
    process.exitCode = requested ? 1 : 0
    return
  }
  writeFileSync(notes, releaseNotes({ ...plan, commit, repository: process.env.GITHUB_REPOSITORY }))
  const day = plan.tag.slice(1, 11).replaceAll('.', '-')
  process.stdout.write(`tag=${plan.tag}\nprevious=${plan.previous ?? ''}\nday=${day}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
