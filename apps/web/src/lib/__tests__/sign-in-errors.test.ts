import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

import { signInError } from '../sign-in-errors'

const nextAuth = realpathSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../../node_modules/next-auth'),
)
const authErrors = (await import(
  pathToFileURL(join(nextAuth, '..', '@auth', 'core', 'errors.js')).href
)) as { isClientError: (error: unknown) => boolean } & Record<string, unknown>

type ErrorClass = (new (message: string) => Error) & { type?: string }

const sentByName = Object.values(authErrors).flatMap((exported) => {
  const { type } = exported as ErrorClass
  if (typeof exported !== 'function' || !type) return []
  return authErrors.isClientError(new (exported as ErrorClass)('refused')) ? [type] : []
})

const unknown = signInError('something Auth.js never sends')

describe('signInError', () => {
  it('knows the errors Auth.js sends by name', () => {
    expect(sentByName).toContain('OAuthAccountNotLinked')
    expect(sentByName.length).toBeGreaterThan(5)
  })

  it.each([...sentByName, 'Configuration'])('explains %s', (code) => {
    expect(signInError(code)).toMatch(/^[A-Z].*\.$/)
    expect(signInError(code)).not.toBe(unknown)
  })

  it('says nothing without an error', () => {
    expect(signInError(undefined)).toBeNull()
  })

  it.each(['<b>hi</b>', 'constructor', '__proto__', '', ['AccessDenied', 'x']])(
    'never repeats %j',
    (code) => {
      expect(signInError(code)).toBe(unknown)
    },
  )
})
