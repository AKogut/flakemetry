import { describe, expect, it } from 'vitest'

import { foundGroups, nextOption, opensSearch, pagesNamed } from '../quick-search'

const PAGES = [
  { label: 'Flaky board', href: '/p/flaky' },
  { label: 'Suite health', href: '/p/suite-health' },
  { label: 'Test health', href: '/p/health' },
]

const key = (
  name: string,
  held: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {},
) => ({
  key: name,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...held,
})

describe('opensSearch', () => {
  it('opens on a slash, except while a person is typing', () => {
    expect(opensSearch(key('/'), false)).toBe(true)
    expect(opensSearch(key('/'), true)).toBe(false)
    expect(opensSearch(key('k'), false)).toBe(false)
  })

  it('opens on the usual shortcut even from a field', () => {
    expect(opensSearch(key('k', { metaKey: true }), true)).toBe(true)
    expect(opensSearch(key('K', { ctrlKey: true }), true)).toBe(true)
    expect(opensSearch(key('/', { ctrlKey: true }), false)).toBe(false)
    expect(opensSearch(key('k', { metaKey: true, altKey: true }), false)).toBe(false)
  })
})

describe('nextOption', () => {
  it('goes around the ends of the list', () => {
    expect(nextOption('ArrowDown', 0, 3)).toBe(1)
    expect(nextOption('ArrowDown', 2, 3)).toBe(0)
    expect(nextOption('ArrowUp', 0, 3)).toBe(2)
    expect(nextOption('ArrowDown', 0, 0)).toBeNull()
    expect(nextOption('Home', 0, 3)).toBeNull()
  })
})

describe('foundGroups', () => {
  it('offers every page before a word is typed, and the matching ones after', () => {
    expect(pagesNamed(PAGES, '').map(({ title }) => title)).toHaveLength(3)
    expect(pagesNamed(PAGES, 'health su').map(({ title }) => title)).toEqual(['Suite health'])
  })

  it('leads to the page of each test and run, and leaves out what found nothing', () => {
    const groups = foundGroups('/p', [], {
      tests: [
        { id: 't', title: 'pays', suite: 'cart', filePath: 'pay.spec.ts', variant: 'webkit' },
      ],
      runs: [
        {
          id: 'r',
          commitSha: 'abcdef0123',
          branch: 'main',
          status: 'failed',
          startedAt: `${new Date().getUTCFullYear()}-12-01T10:00:00.000Z`,
        },
      ],
    })

    expect(groups).toEqual([
      {
        label: 'Tests',
        items: [
          {
            key: 'test-t',
            title: 'pays',
            detail: 'cart · pay.spec.ts',
            variant: 'webkit',
            href: '/p/tests/t',
          },
        ],
      },
      {
        label: 'Runs',
        items: [
          {
            key: 'run-r',
            title: 'abcdef0 on main',
            detail: 'failed, Dec 1, 10:00 UTC',
            href: '/p/runs/r',
          },
        ],
      },
    ])
    expect(foundGroups('/p', [], null)).toEqual([])
  })
})
