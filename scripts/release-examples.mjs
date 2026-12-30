import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { gitRepository, planRelease, productReleases } from './product-release.mjs'

const RELEASE = String.raw`v\d{4}\.\d{2}\.\d{2}(?:\.\d+)?`
const COMMIT = '[0-9a-f]{40}'

const EXAMPLES = {
  'deploy/helm/example-values.yaml': { names: [`(?<=^  tag: )${RELEASE}`] },
  'deploy/helm/flakemetry/values.yaml': { names: [`(?<=release, such as )${RELEASE}`] },
  'deploy/RUNBOOK.md': {
    names: [`(?<=^git fetch origin tag )${RELEASE}`, `(?<=^git checkout )${RELEASE}`],
  },
  'apps/docs/guide/github-action.md': {
    names: [`(?<=release, such as \`@)${RELEASE}`, `(?<=@${COMMIT} # )${RELEASE}`],
    commits: [`(?<=@)${COMMIT}(?= # ${RELEASE})`],
  },
  'apps/docs/guide/self-hosting.md': {
    names: [`(?<=/flakemetry-api:)${RELEASE}`, `(?<=tag you deploy in place of \`)${RELEASE}`],
  },
}

const found = (text, patterns = []) =>
  patterns.map((pattern) => text.match(new RegExp(pattern, 'gm')) ?? [])

const replaced = (text, patterns = [], value) =>
  patterns.reduce((result, pattern) => result.replace(new RegExp(pattern, 'gm'), value), text)

export const readExamples = (root) =>
  Object.keys(EXAMPLES).map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }))

export const withRelease = (examples, release) =>
  examples.map(({ file, text }) => {
    const { names, commits } = EXAMPLES[file]
    return { file, text: replaced(replaced(text, names, release.name), commits, release.commit) }
  })

export const accepted = (repository, day) => {
  const tags = repository.tags()
  const releases = productReleases(tags)
  const commit = repository.head()
  const { tag } = planRelease({ ...repository, commit, tags, day, requested: false })
  const isPending = tag !== undefined && !releases.some(({ name }) => name === tag)
  return releases.slice(0, isPending ? 1 : 2)
}

export const problemsOf = (examples, releases) =>
  examples.flatMap(({ file, text }) => {
    const names = found(text, EXAMPLES[file].names)
    const commits = found(text, EXAMPLES[file].commits)
    if ([...names, ...commits].some((matches) => matches.length === 0)) {
      return [
        `${file} has lost an example that names a release. Change EXAMPLES in this script too.`,
      ]
    }
    const named = releases.filter(({ name }) => names.flat().includes(name))
    return [
      ...names.flat().filter((name) => !named.some((release) => release.name === name)),
      ...commits.flat().filter((commit) => !named.some((release) => release.commit === commit)),
    ].map((other) => `${file} names ${other}.`)
  })

const main = () => {
  const { values } = parseArgs({ options: { write: { type: 'boolean', default: false } } })
  const root = resolve(import.meta.dirname, '..')
  const repository = gitRepository(root)
  const [newest] = productReleases(repository.tags())
  if (!newest) {
    process.stderr.write('There is no tag of a product release here. Run git fetch --tags first.\n')
    process.exitCode = 1
    return
  }
  const examples = readExamples(root)
  if (values.write) {
    for (const { file, text } of withRelease(examples, newest)) {
      writeFileSync(join(root, file), text)
    }
    process.stdout.write(`The examples name ${newest.name}.\n`)
    return
  }
  const releases = accepted(repository, new Date())
  const problems = problemsOf(examples, releases)
  if (problems.length === 0) return
  const names = releases.map(({ name }) => name).join(' or ')
  const advice = `The examples have to name ${names}. Run node scripts/release-examples.mjs --write.`
  process.stderr.write(`${[...problems, advice].join('\n')}\n`)
  process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
