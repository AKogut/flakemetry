import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

import { authCookies } from '../auth-cookies'

interface Cookie {
  name: string
  options: { path?: string; secure?: boolean; domain?: string }
}

const nextAuth = realpathSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../../node_modules/next-auth'),
)
const { defaultCookies } = (await import(
  pathToFileURL(join(nextAuth, '..', '@auth', 'core', 'lib', 'utils', 'cookie.js')).href
)) as { defaultCookies: (secure: boolean) => Record<string, Cookie> }

describe('the cookies of the sign-in', () => {
  it('belong to the host of the dashboard alone when it is opened over https', () => {
    const named: Record<string, { name: string }> = authCookies({
      AUTH_URL: 'https://flakemetry.example.com',
    })!
    const sent = Object.entries(defaultCookies(true)).map(([key, cookie]) => ({
      name: named[key]?.name ?? cookie.name,
      ...cookie.options,
    }))

    expect(sent.length).toBeGreaterThan(5)
    for (const cookie of sent) {
      expect(cookie.name).toMatch(/^__Host-authjs\./)
      expect(cookie).toMatchObject({ path: '/', secure: true })
      expect(cookie).not.toHaveProperty('domain')
    }
    expect(new Set(sent.map(({ name }) => name)).size).toBe(sent.length)
  })

  it.each([undefined, '', 'http://localhost:3000', 'not an address'])(
    'keep the names of Auth.js for the address %j',
    (address) => {
      expect(authCookies({ AUTH_URL: address })).toBeUndefined()
    },
  )
})
