import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ParamsChip } from '../params-chip'

const chip = (label: string | null | undefined): string =>
  renderToStaticMarkup(<ParamsChip label={label} />)

describe('ParamsChip', () => {
  it('shows the parameters next to a title', () => {
    expect(chip('firefox')).toBe(' <span class="pill">firefox</span>')
  })

  it('shows nothing for a test without parameters', () => {
    expect(chip(null)).toBe('')
    expect(chip(undefined)).toBe('')
  })

  it('cuts a long value and keeps all of it in the title', () => {
    const label = `payload=${'x'.repeat(500)}`

    expect(chip(label)).toBe(` <span class="pill" title="${label}">${label.slice(0, 120)}…</span>`)
  })
})
