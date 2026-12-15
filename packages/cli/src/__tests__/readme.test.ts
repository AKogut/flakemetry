import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { createDefaultRegistry } from '../index'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const readme = join(root, 'README.md')
const guides = resolve(root, '../../apps/docs/guide')
const guide = join(guides, 'cli.md')

const registry = createDefaultRegistry()
const names = registry.list().map((module) => module.name)

const named = (text: string, name: string): boolean =>
  new RegExp(`flakemetry(?:/cli)? ${name}([ \`]|$)`, 'm').test(text)

const missingFrom = (path: string): string[] => {
  const text = readFileSync(path, 'utf8')
  return names.filter((name) => !named(text, name))
}

describe('the commands the CLI registers', () => {
  it('are there to be checked', () => {
    expect(names.length).toBeGreaterThan(0)
  })

  it('are all named in the README npm shows', () => {
    expect(missingFrom(readme)).toEqual([])
  })

  it('are all named in the CLI guide', () => {
    expect(missingFrom(guide)).toEqual([])
  })
})

describe('the npx command in the docs', () => {
  const pages = readdirSync(guides)
    .filter((name) => name.endsWith('.md'))
    .map((name) => join(guides, name))

  it('names the scoped package, since npm has no flakemetry package of ours', () => {
    const bare = [readme, ...pages].filter((path) =>
      /npx (?:--?\S+ )*flakemetry\b/.test(readFileSync(path, 'utf8')),
    )
    expect(bare).toEqual([])
  })
})

describe('the README', () => {
  it('no longer calls the command surface small', () => {
    expect(readFileSync(readme, 'utf8')).not.toContain('intentionally small')
  })
})
