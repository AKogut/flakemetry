import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BINARY_TYPES = new Set([
  '.gif',
  '.gz',
  '.ico',
  '.jpeg',
  '.jpg',
  '.mp4',
  '.pdf',
  '.png',
  '.webm',
  '.webp',
  '.woff',
  '.woff2',
  '.zip',
])

export const findNulBytes = (root) =>
  execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((file) => file !== '' && !BINARY_TYPES.has(extname(file).toLowerCase()))
    .filter((file) => existsSync(join(root, file)))
    .flatMap((file) => {
      const content = readFileSync(join(root, file))
      const position = content.indexOf(0)
      if (position === -1) return []
      return { file, line: content.subarray(0, position).toString('latin1').split('\n').length }
    })

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = findNulBytes(fileURLToPath(new URL('..', import.meta.url)))
  for (const { file, line } of found) {
    process.stderr.write(`${file}:${line} holds a NUL byte. Write it as an escape, such as \\0.\n`)
  }
  if (found.length > 0) process.exitCode = 1
  else process.stdout.write('No source file holds a NUL byte.\n')
}
