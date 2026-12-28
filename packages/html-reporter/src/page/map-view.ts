import type { ReportData } from '../data'
import { h } from './dom'
import { formatDuration, OUTCOME_NAMES, tickStep } from './format'
import { type Bar, barAt, layOut } from './run-map'

const LANE = 14
const LANE_WHEN_MANY = 9
const GAP = 3
const MIN_BAR = 2
const SLACK_PX = 6

export interface MapView {
  element: HTMLElement
  draw: (shown: ReadonlySet<number>, selected: number | null) => void
}

const colorsOf = (element: HTMLElement): ((name: string) => string) => {
  const probe = h('span', { class: 'offscreen' })
  element.append(probe)
  const known = new Map<string, string>()
  return (name) => {
    const color = known.get(name)
    if (color) return color
    probe.style.color = `var(--${name})`
    const computed = getComputedStyle(probe).color
    known.set(name, computed)
    return computed
  }
}

export const createMapView = (
  data: ReportData,
  onPick: (test: number, tryIndex: number) => void,
): MapView | null => {
  const map = layOut(data)
  if (map.bars.length === 0) return null

  const laneHeight = map.lanes > 6 ? LANE_WHEN_MANY : LANE
  const height = map.lanes * (laneHeight + GAP) - GAP
  const canvas = h('canvas', { class: 'map-canvas', 'aria-hidden': 'true' })
  const axis = h('div', { class: 'map-axis', 'aria-hidden': 'true' })
  const hint = map.isMeasured
    ? 'Every try, when it ran and for how long. Choose one to read it.'
    : 'Every try and how long it took, in the order of the files. Choose one to read it.'
  const readout = h('p', { class: 'map-readout' }, hint)
  const element = h(
    'section',
    { class: 'map', 'aria-label': 'Map of the run' },
    h('div', { class: 'map-plot' }, canvas, axis),
    readout,
  )
  canvas.style.height = `${height}px`

  let shown: ReadonlySet<number> = new Set()
  let selected: number | null = null
  let pointed: Bar | null = null

  const step = tickStep(map.durationMs, 6)
  for (let at = 0; at <= map.durationMs; at += step) {
    const tick = h('span', { class: 'tick' }, at === 0 ? '0' : formatDuration(at))
    tick.style.left = `${(at / map.durationMs) * 100}%`
    if (at / map.durationMs > 0.94) tick.classList.add('last')
    axis.append(tick)
  }

  const paint = (): void => {
    const width = canvas.clientWidth
    if (width === 0) return
    const ratio = window.devicePixelRatio || 1
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    const context = canvas.getContext('2d')
    if (!context) return
    context.scale(ratio, ratio)
    const color = colorsOf(element)
    const scale = width / map.durationMs

    context.fillStyle = color('surface-2')
    for (let lane = 0; lane < map.lanes; lane += 1) {
      context.fillRect(0, lane * (laneHeight + GAP), width, laneHeight)
    }

    const boxOf = (bar: Bar): [number, number, number, number] => {
      const { outcome } = data.tests[bar.test]!.tries[bar.tryIndex]!
      const isFailure = outcome === 'failed'
      const size = Math.max(MIN_BAR, (bar.endMs - bar.startMs) * scale - 1)
      const inset = isFailure || data.tests[bar.test]!.outcome === 'flaky' ? 0 : laneHeight / 4
      const x = Math.min(bar.startMs * scale, width - size)
      return [x, bar.lane * (laneHeight + GAP) + inset, size, laneHeight - inset * 2]
    }
    const isProblem = ({ test }: Bar): boolean =>
      ['failed', 'flaky'].includes(data.tests[test]!.outcome)
    for (const wanted of [false, true]) {
      for (const bar of map.bars) {
        if (isProblem(bar) !== wanted) continue
        const test = data.tests[bar.test]!
        const failed = test.tries[bar.tryIndex]!.outcome === 'failed'
        context.globalAlpha = shown.has(bar.test) ? 1 : 0.18
        context.fillStyle = color(
          test.outcome === 'failed' ? 'fail' : test.outcome === 'flaky' ? 'flaky' : 'map-pass',
        )
        const box = boxOf(bar)
        if (test.outcome === 'flaky' && !failed && box[2] > 5) {
          context.strokeStyle = color('flaky')
          context.lineWidth = 1.5
          context.strokeRect(box[0] + 0.75, box[1] + 0.75, box[2] - 1.5, box[3] - 1.5)
        } else context.fillRect(...box)
      }
    }
    context.globalAlpha = 1
    context.strokeStyle = color('text')
    context.lineWidth = 2
    for (const bar of map.bars) {
      if (bar.test !== selected && bar !== pointed) continue
      const [x, y, size, tall] = boxOf(bar)
      context.strokeRect(
        Math.max(1, x - 1),
        Math.max(1, y),
        Math.min(size + 2, width - x),
        Math.min(tall, height - y - 1),
      )
    }
    element.querySelector(':scope > .offscreen')?.remove()
  }

  const barUnder = (event: MouseEvent): Bar | null => {
    const box = canvas.getBoundingClientRect()
    const perPixel = map.durationMs / box.width
    const lane = Math.floor((event.clientY - box.top) / (laneHeight + GAP))
    return barAt(map, lane, (event.clientX - box.left) * perPixel, SLACK_PX * perPixel)
  }

  const describe = (bar: Bar | null): void => {
    if (bar === pointed) return
    pointed = bar
    canvas.classList.toggle('pointed', bar !== null)
    if (!bar) readout.textContent = hint
    else {
      const test = data.tests[bar.test]!
      const { outcome, durationMs } = test.tries[bar.tryIndex]!
      const which = test.tries.length > 1 ? `, try ${bar.tryIndex + 1} of ${test.tries.length}` : ''
      const from = map.isMeasured ? `, from ${formatDuration(bar.startMs)}` : ''
      readout.replaceChildren(
        h('b', {}, test.title),
        ` ${OUTCOME_NAMES[outcome].toLowerCase()}${which}, took ${formatDuration(durationMs)}${from}`,
      )
    }
    paint()
  }

  canvas.addEventListener('mousemove', (event) => describe(barUnder(event)))
  canvas.addEventListener('mouseleave', () => describe(null))
  canvas.addEventListener('click', (event) => {
    const bar = barUnder(event)
    if (bar) onPick(bar.test, bar.tryIndex)
  })
  new ResizeObserver(paint).observe(canvas)

  return {
    element,
    draw: (nextShown, nextSelected) => {
      shown = nextShown
      selected = nextSelected
      paint()
    },
  }
}
