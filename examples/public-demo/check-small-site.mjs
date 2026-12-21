import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { missingFrom } from './lib/small-site.mjs'

const [site] = process.argv.slice(2)
if (!site) {
  process.stderr.write('usage: check-small-site.mjs <site directory>\n')
  process.exit(1)
}

const web = (process.env.DEMO_WEB_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
const pages = new Map(
  globSync('**/*.html', { cwd: site }).map((page) => [
    page,
    readFileSync(join(site, page), 'utf8'),
  ]),
)
const problems = missingFrom(pages, web)
if (problems.length > 0) {
  for (const problem of problems) process.stderr.write(`${problem}\n`)
  process.stderr.write(`${problems.length} thing(s) missing from the site\n`)
  process.exit(1)
}
process.stdout.write(`the ${pages.size} page(s) show everything the small history has\n`)
