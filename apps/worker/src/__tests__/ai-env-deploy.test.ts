import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

const readByResolveProvider = (): string[] => [
  ...new Set(
    [...read('packages/ai/src/providers/index.ts').matchAll(/env\.(FLAKEMETRY_AI_[A-Z_]+)/g)].map(
      (match) => match[1] as string,
    ),
  ),
]

const workerBlock = (compose: string): string => {
  const start = compose.indexOf('\n  worker:\n')
  const end = compose.indexOf('\n  web:\n', start)
  return compose.slice(start, end)
}

describe('the AI provider settings reach the worker', () => {
  const variables = readByResolveProvider()

  it('finds the variables it is checking', () => {
    expect(variables).toEqual(
      expect.arrayContaining([
        'FLAKEMETRY_AI_PROVIDER',
        'FLAKEMETRY_AI_TIMEOUT_MS',
        'FLAKEMETRY_AI_TEMPERATURE',
      ]),
    )
  })

  it.each(['docker-compose.yml', 'deploy/compose/docker-compose.yml'])(
    '%s passes every one of them through',
    (file) => {
      const worker = workerBlock(read(file))
      for (const name of variables) expect(worker, name).toContain(`${name}:`)
    },
  )

  it('the Helm chart sets every one of them on the worker', () => {
    const worker = read('deploy/helm/flakemetry/templates/worker-deployment.yaml')
    for (const name of variables) expect(worker, name).toMatch(new RegExp(`name: ${name}\\b`))
  })
})
