import { h } from './dom'
import { formatTick, tickStep } from './format'
import { labelSides } from './label-sides'

export const createAxis = (name: string, durationMs: number, most: number): HTMLElement => {
  const step = tickStep(durationMs, most)
  const ticks: { at: number; element: HTMLElement; label: HTMLElement }[] = []
  for (let at = 0; at <= durationMs; at += step) {
    const label = h('span', {}, formatTick(at))
    const element = h('span', { class: 'tick' }, label)
    element.style.left = `${(at / durationMs) * 100}%`
    ticks.push({ at, element, label })
  }
  const axis = h(
    'div',
    { class: name, 'aria-hidden': 'true' },
    ...ticks.map(({ element }) => element),
  )

  new ResizeObserver(() => {
    const width = axis.clientWidth
    if (width === 0) return
    const places = ticks.map(({ at, label }) => ({
      x: (at / durationMs) * width,
      width: label.offsetWidth,
    }))
    labelSides(places, width).forEach((side, index) => {
      ticks[index]!.element.dataset.label = side
    })
  }).observe(axis)
  return axis
}
