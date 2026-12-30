import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const tokens = readFileSync(join(__dirname, '..', '..', 'app', 'styles', 'tokens.css'), 'utf8')

const pairs = new Map(
  [...tokens.matchAll(/--([\w-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/g)].map(
    ([, name, light, dark]) => [name!, { light: light!, dark: dark! }],
  ),
)

const colorOf = (name: string, theme: 'light' | 'dark'): string => {
  if (name === 'on-accent') return '#ffffff'
  const pair = pairs.get(name)
  if (!pair) throw new Error(`tokens.css has no color called --${name}`)
  return pair[theme]
}

const luminance = (color: string): number => {
  const [red, green, blue] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(color.slice(at, at + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

const contrast = (one: string, other: string): number => {
  const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

const INKS = ['text', 'muted', 'accent', 'pass', 'fail', 'flaky', 'skip']
const SURFACES = ['bg', 'surface', 'surface-2']
const ON_THEIR_OWN = [
  ['on-accent', 'accent-strong'],
  ['text', 'accent-soft'],
  ['accent', 'accent-soft'],
  ['muted', 'accent-soft'],
  ['text', 'pass-soft'],
  ['pass', 'pass-soft'],
  ['text', 'fail-soft'],
  ['fail', 'fail-soft'],
  ['text', 'flaky-soft'],
  ['flaky', 'flaky-soft'],
]
const TEXTS = [...INKS.flatMap((ink) => SURFACES.map((surface) => [ink, surface])), ...ON_THEIR_OWN]

describe.each(['light', 'dark'] as const)('the colors of the %s theme', (theme) => {
  it.each(TEXTS)('%s reads on %s', (ink, surface) => {
    expect(contrast(colorOf(ink!, theme), colorOf(surface!, theme))).toBeGreaterThanOrEqual(4.5)
  })

  it.each(SURFACES)('the edge of a field shows on %s', (surface) => {
    expect(
      contrast(colorOf('border-strong', theme), colorOf(surface, theme)),
    ).toBeGreaterThanOrEqual(3)
  })
})
