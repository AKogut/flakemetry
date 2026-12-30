import type { JsonRecord } from '@flakemetry/contracts'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { hashParams } from '../fingerprint'

const STORED_HASHES: [params: Record<string, unknown>, hash: string][] = [
  [{ variant: 'chromium' }, '4933f423e829ec80'],
  [{ locale: 'uk', browser: 'firefox' }, 'b9ecc7d5955a2094'],
  [{ browser: 'firefox', locale: 'uk' }, 'b9ecc7d5955a2094'],
  [{ count: 1, ratio: 0.5, big: 1e21, negative: -0 }, '7a6c327e7be175c2'],
  [{ on: true, off: false, none: null }, 'e63785c3ef62bf15'],
  [{ list: [3, 1, 2], mixed: ['a', 1, null, true], empty: [] }, 'aa887e4d7da8a785'],
  [{ grid: [[1, 2], [3]] }, '5bf24f916c3af3f5'],
  [{ missing: undefined, kept: 'x' }, 'f7745967f9ca68fe'],
  [{ missing: undefined }, '44136fa355b3678a'],
  [{ list: [undefined, 1] }, 'a30943c5bfc81b9f'],
  [{ nothing: {} }, '15fcc7a2d5d5028f'],
  [{ ten: NaN, more: Infinity }, '611abe794162c6ab'],
  [{ at: new Date('2026-12-18T00:00:00.000Z') }, '6e80561ac75e15c6'],
  [{ 10: 'ten', 9: 'nine', a: 'letter' }, '682a153dff1df28a'],
  [{ B: 1, a: 2, Z: 3, é: 4, _: 5 }, 'e8fdb0c8fe0fb349'],
  [{ '': 'no name', 'with space': ' ', quote: '"' }, '58b216a533bd043d'],
  [{ text: 'Привіт 😀\n' }, 'f4b4a71cbc6d6df8'],
  [JSON.parse('{"__proto__": 1, "a": 2}'), '0c4b7a2b4e04ba30'],
]

const hashOf = (params: Record<string, unknown>) => hashParams(params as JsonRecord)

const reversed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reversed)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, entry]) => [key, reversed(entry)]),
  )
}

describe('hashParams', () => {
  it.each(STORED_HASHES)('keeps the hash that tests with %j are stored under', (params, hash) => {
    expect(hashOf(params)).toBe(hash)
  })

  it('gives no hash to a test without parameters', () => {
    expect([hashParams({}), hashParams(null), hashParams(undefined)]).toEqual([null, null, null])
  })

  it('takes the hash that scrubbed parameters carry, and only when it is one', () => {
    const hash = hashOf({ password: 'hunter2' })
    expect(hashOf({ password: '[REDACTED]', 'test.params_hash': hash })).toBe(hash)
    expect(hashOf({ 'test.params_hash': 'webkit' })).toMatch(/^[0-9a-f]{16}$/)
  })

  it.each([
    ['an object', { user: { role: 'admin' } }, { user: { role: 'guest' } }],
    ['a deeper object', { a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }],
    ['the name of a nested key', { a: { b: 1 } }, { a: { c: 1 } }],
    ['an object in a list', { rows: [{ id: 1 }] }, { rows: [{ id: 2 }] }],
    ['a nested key that is also a top one', { id: 1, of: { id: 1 } }, { id: 1, of: { id: 2 } }],
    ['the order of a list', { of: { list: [1, 2] } }, { of: { list: [2, 1] } }],
    ['an empty object', { a: {} }, { a: { b: null } }],
    ['a list instead of an object', { a: ['x'] }, { a: { 0: 'x' } }],
  ])('tells apart two sets that differ in %s', (_difference, one, other) => {
    expect(hashOf(one)).not.toBe(hashOf(other))
  })

  it('does not depend on the order of the keys at any depth', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.jsonValue()), (params) => {
        expect(hashOf(reversed(params) as JsonRecord)).toBe(hashOf(params))
      }),
      { numRuns: 1_000 },
    )
  })
})
