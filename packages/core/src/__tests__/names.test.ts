import { describe, expect, it } from 'vitest'

import { MAX_STORED_NAME_BYTES, storedName } from '../names'

const bytes = (text: string) => Buffer.byteLength(text)

describe('storedName', () => {
  it.each(['', 'logs in', 'a'.repeat(MAX_STORED_NAME_BYTES), '😀'.repeat(250)])(
    'leaves a name that fits as it is',
    (name) => {
      expect(storedName(name)).toBe(name)
    },
  )

  it('cuts a longer name and says so at its end', () => {
    const stored = storedName('a'.repeat(MAX_STORED_NAME_BYTES + 1))

    expect(stored).toMatch(/^a+… \[[0-9a-f]{8}\]$/)
    expect(bytes(stored)).toBe(MAX_STORED_NAME_BYTES)
  })

  it.each(['', 'x', 'xy', 'xyz'])('never cuts a character in half, after "%s"', (start) => {
    const stored = storedName(`${start}${'😀'.repeat(400)}`)

    expect(stored).toMatch(/^[xyz]*(😀)+… \[[0-9a-f]{8}\]$/u)
    expect(bytes(stored)).toBeLessThanOrEqual(MAX_STORED_NAME_BYTES)
  })

  it('keeps two names apart that differ only after the cut', () => {
    const start = 'a'.repeat(2_000)

    expect(storedName(`${start}1`)).not.toBe(storedName(`${start}2`))
    expect(storedName(`${start}1`)).toBe(storedName(`${start}1`))
  })
})
