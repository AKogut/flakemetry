import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { writeBatch } from './lib/history.mjs'
import { smallHistory } from './lib/small-history.mjs'

const [directory] = process.argv.slice(2)
if (!directory) {
  process.stderr.write('usage: small-history.mjs <new directory>\n')
  process.exit(1)
}
if (existsSync(directory) && readdirSync(directory).length > 0) {
  process.stderr.write(`${directory} is not empty\n`)
  process.exit(1)
}

const web = (process.env.DEMO_WEB_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
const { batches, analyses } = smallHistory(new Date(), web)
mkdirSync(directory, { recursive: true })
for (const { slug, source, batch } of batches) writeBatch(directory, slug, batch, source)
writeFileSync(join(directory, 'analyses.json'), `${JSON.stringify(analyses, null, 2)}\n`)
process.stdout.write(`wrote ${batches.length} run(s)\n`)
