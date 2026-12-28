import type { Outcome, SpanKind } from '../data'
import { type Shape, svg } from './dom'

const line = (d: string): Shape => ['path', { class: 'ink', d }]

const SHAPES: Record<Outcome, readonly Shape[]> = {
  passed: [['circle', { class: 'body', cx: 8, cy: 8, r: 7 }], line('M5 8.2l2.1 2.1L11 6.1')],
  failed: [
    ['rect', { class: 'body', x: 1.5, y: 1.5, width: 13, height: 13, rx: 2 }],
    line('M5.5 5.5l5 5M10.5 5.5l-5 5'),
  ],
  flaky: [
    ['circle', { class: 'rim', cx: 8, cy: 8, r: 6.1 }],
    ['path', { class: 'body', d: 'M8 1.9a6.1 6.1 0 0 1 0 12.2z' }],
  ],
  skipped: [
    ['circle', { class: 'rim', cx: 8, cy: 8, r: 6.1 }],
    ['path', { class: 'rim', d: 'M5.2 8h5.6' }],
  ],
}

export const glyph = (outcome: Outcome, names = ''): SVGElement =>
  svg(16, SHAPES[outcome], `glyph ${outcome} ${names}`.trim())

export const chevron = (): SVGElement => svg(16, [['path', { d: 'M6 4l4 4-4 4' }]], 'chevron')

export const brandMark = (): SVGElement =>
  svg(
    22,
    [
      ['rect', { class: 'body', x: 1, y: 1, width: 20, height: 20, rx: 5 }],
      ['path', { class: 'ink', d: 'M4.5 13h3l2-6 3 9 2-5h3' }],
    ],
    'brand-mark',
  )

export const KIND_NAMES: Record<SpanKind, string> = {
  step: 'Step',
  http: 'HTTP',
  browser: 'Browser',
  other: 'Other',
}
