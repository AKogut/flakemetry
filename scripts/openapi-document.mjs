import { realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const readDocument = async (root) => {
  const built = pathToFileURL(join(resolve(root), 'apps/api/dist/app.js')).href
  const { buildApp } = await import(built)
  const app = buildApp({ prisma: {}, store: null })
  try {
    const answer = await app.inject({ method: 'GET', url: '/openapi.json' })
    if (answer.statusCode !== 200) throw new Error(`/openapi.json answered ${answer.statusCode}`)
    return answer.json()
  } finally {
    await app.close()
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, file] = process.argv.slice(2)
  if (!root || !file) {
    process.stderr.write('usage: node scripts/openapi-document.mjs <checkout> <file>\n')
    process.exit(2)
  }
  writeFileSync(file, `${JSON.stringify(await readDocument(root), null, 2)}\n`)
}
