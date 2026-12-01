import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const WORKSPACE_DIRECTORIES = ['packages', 'apps']
const NEVER_VERSIONED = '0.0.0'

const root = process.argv[2] ?? process.cwd()

const manifests = WORKSPACE_DIRECTORIES.flatMap((directory) => {
  const parent = join(root, directory)
  if (!existsSync(parent)) return []
  return readdirSync(parent)
    .map((name) => join(parent, name, 'package.json'))
    .filter((file) => existsSync(file))
})

const held = []
for (const file of manifests) {
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  if (manifest.private || manifest.version !== NEVER_VERSIONED) continue
  writeFileSync(file, `${JSON.stringify({ ...manifest, private: true }, null, 2)}\n`)
  held.push(manifest.name)
}

if (held.length > 0) {
  process.stdout.write(
    [
      `### Packages waiting for their first version: ${held.length}`,
      '',
      ...held.map((name) => `- \`${name}\``),
      '',
      `A package at ${NEVER_VERSIONED} has never been through a version pull request, so it is held back from this publish rather than published as ${NEVER_VERSIONED}. Its first version pull request publishes it.`,
      '',
    ].join('\n'),
  )
}
