import { describe, expect, it } from 'vitest'

import { codeCell, insideCell } from '../markdown'

describe('insideCell', () => {
  it.each([
    ['a | b', 'a \\| b'],
    ['a||b', 'a\\|\\|b'],
    ['a\\|b', 'a\\\\\\|b'],
    ['C:\\dir\\a', 'C:\\dir\\a'],
  ])('keeps %s in its cell', (code, cell) => {
    expect(insideCell(code)).toBe(cell)
  })

  it('takes very many backslashes', () => {
    const code = `${'\\'.repeat(200_000)}x`

    expect(insideCell(code)).toBe(code)
  }, 5_000)
})

describe('codeCell', () => {
  it('is one line of code without backticks', () => {
    expect(codeCell('opens `cart`\n| now')).toBe('`opens cart \\| now`')
  })
})
