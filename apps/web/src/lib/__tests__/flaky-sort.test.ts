import { describe, expect, it } from 'vitest'

import { findOnBoard, nextSort, parseSort, sortBoard } from '../flaky-sort'

type Item = Parameters<typeof sortBoard>[0][number]

const item = (title: string, over: Partial<Item> = {}): Item => ({
  testIdentityId: title,
  filePath: 'e2e/cart.spec.ts',
  suite: 'cart',
  title,
  variant: null,
  params: null,
  score: 0.5,
  flipRate: 0,
  passOnRerunRate: 0,
  trend: 'stable',
  lastFlakedAt: null,
  quarantineCandidate: false,
  quarantined: false,
  owners: [],
  ...over,
})

const titles = (items: Item[]): string[] => items.map(({ title }) => title)

describe('parseSort', () => {
  it('ranks by the score unless the address names another column', () => {
    for (const value of [undefined, '', 'nothing', '-', 'constructor', ['flips', 'last']]) {
      expect(parseSort(value)).toEqual({ key: 'score', ascending: false })
    }
  })

  it('starts numbers at the highest and names at the first letter', () => {
    expect(parseSort('flips')).toEqual({ key: 'flips', ascending: false })
    expect(parseSort('-flips')).toEqual({ key: 'flips', ascending: true })
    expect(parseSort('test')).toEqual({ key: 'test', ascending: true })
    expect(parseSort('-test')).toEqual({ key: 'test', ascending: false })
  })
})

describe('nextSort', () => {
  it('turns the order around on a second click and back on a third', () => {
    expect(nextSort('flips', parseSort(undefined))).toBe('flips')
    expect(nextSort('flips', parseSort('flips'))).toBe('-flips')
    expect(nextSort('flips', parseSort('-flips'))).toBe('flips')
  })

  it('leaves the usual order out of the address', () => {
    expect(nextSort('score', parseSort('flips'))).toBeUndefined()
    expect(nextSort('score', parseSort(undefined))).toBe('-score')
  })
})

describe('sortBoard', () => {
  it('sorts by each column and keeps the ranking between equals', () => {
    const board = [
      item('test 10', { flipRate: 0.1, lastFlakedAt: new Date('2026-12-01') }),
      item('test 2', { flipRate: 0.4 }),
      item('test 1', { flipRate: 0.1, lastFlakedAt: new Date('2026-12-05') }),
    ]

    expect(titles(sortBoard(board, parseSort('flips')))).toEqual(['test 2', 'test 10', 'test 1'])
    expect(titles(sortBoard(board, parseSort('last')))).toEqual(['test 1', 'test 10', 'test 2'])
    expect(titles(sortBoard(board, parseSort('test')))).toEqual(['test 1', 'test 2', 'test 10'])
    expect(titles(board)).toEqual(['test 10', 'test 2', 'test 1'])
  })
})

describe('findOnBoard', () => {
  it('finds every word in the name, the place, the variant or the owner', () => {
    const board = [
      item('adds an item', { variant: 'webkit' }),
      item('pays', { owners: ['@acme/payments'], filePath: 'e2e/pay.spec.ts' }),
    ]

    expect(titles(findOnBoard(board, 'ADDS webkit'))).toEqual(['adds an item'])
    expect(titles(findOnBoard(board, 'payments'))).toEqual(['pays'])
    expect(titles(findOnBoard(board, 'pay.spec'))).toEqual(['pays'])
    expect(titles(findOnBoard(board, 'adds payments'))).toEqual([])
    expect(findOnBoard(board, ' ')).toHaveLength(2)
  })
})
