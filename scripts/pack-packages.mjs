import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { archiveName, publishedPackages } from './published-packages.mjs'

const destination = resolve(process.argv[2])
mkdirSync(destination, { recursive: true })

for (const { directory, manifest } of publishedPackages(process.cwd())) {
  execFileSync('pnpm', ['pack', '--pack-destination', destination], {
    cwd: directory,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const archive = join(destination, archiveName(manifest))
  if (!existsSync(archive)) throw new Error(`pnpm pack did not write ${archive}`)
  process.stdout.write(`${archive}\n`)
}
