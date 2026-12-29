import type * as Database from '@flakemetry/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { requireUser } from '../session'
import { requireProjectViewer } from '../viewer'

const visit = vi.hoisted(() => ({ path: '/', userId: null as string | null, isDatabaseUp: true }))

vi.mock('../auth', () => ({
  auth: async () => (visit.userId ? { user: { id: visit.userId } } : null),
}))
vi.mock('../tenant', () => ({ resolveProjectViewer: async () => null }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-flakemetry-path': visit.path }),
}))
vi.mock('@flakemetry/db', async (load) => {
  const { createPrismaClient } = await load<typeof Database>()
  const unreachable = createPrismaClient('postgresql://nobody@127.0.0.1:1/none')
  return {
    getPrismaClient: () => ({
      $queryRaw: async (query: TemplateStringsArray) =>
        visit.isDatabaseUp ? [] : unreachable.$queryRaw(query),
    }),
  }
})

const PAGE = '/projects/1/tests/2?attempt=3'

const redirectTo = (address: string) => ({ digest: expect.stringContaining(`;${address};`) })

describe.each([
  ['a page for members', () => requireUser()],
  ['a page of a project', () => requireProjectViewer('1')],
])('%s', (_name, open) => {
  beforeEach(() => {
    visit.path = PAGE
    visit.userId = null
    visit.isDatabaseUp = true
  })

  it('asks a visitor to sign in and remembers the page', async () => {
    await expect(open()).rejects.toMatchObject(
      redirectTo(`/sign-in?next=${encodeURIComponent(PAGE)}`),
    )
  })

  it('fails instead of asking to sign in when the database does not answer', async () => {
    visit.isDatabaseUp = false

    const failure: unknown = await open().then(
      () => null,
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toContain('NEXT_REDIRECT')
  })
})

describe('somebody who is signed in', () => {
  it('is sent home from a project they cannot open, not to the sign-in page', async () => {
    visit.userId = 'someone'
    await expect(requireProjectViewer('1')).rejects.toMatchObject(redirectTo('/'))
  })
})
