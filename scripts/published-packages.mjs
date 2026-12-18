import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const archiveName = ({ name, version }) =>
  `${name.replace(/^@/, '').replaceAll('/', '-')}-${version}.tgz`

const workspaceDependencies = ({ manifest }, names) =>
  Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies }).filter((name) =>
    names.has(name),
  )

const dependenciesFirst = (packages) => {
  const byName = new Map(packages.map((entry) => [entry.manifest.name, entry]))
  const ordered = new Set()
  const visit = (entry, path) => {
    if (ordered.has(entry)) return
    if (path.includes(entry)) {
      throw new Error(
        `packages depend on each other: ${path.map((one) => one.manifest.name).join(', ')}`,
      )
    }
    for (const name of workspaceDependencies(entry, byName)) {
      visit(byName.get(name), [...path, entry])
    }
    ordered.add(entry)
  }
  for (const entry of packages) visit(entry, [])
  return [...ordered]
}

export const publishedPackages = (root) => {
  const parent = join(root, 'packages')
  return dependenciesFirst(
    readdirSync(parent)
      .sort()
      .map((name) => join(parent, name))
      .filter((directory) => existsSync(join(directory, 'package.json')))
      .map((directory) => ({
        directory,
        manifest: JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')),
      }))
      .filter(({ manifest }) => !manifest.private),
  )
}
