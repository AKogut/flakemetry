import type { ReportTry } from '../data'
import { h } from './dom'
import { formatDuration, tickStep } from './format'
import { chevron, KIND_NAMES } from './glyphs'
import { type StepNode, stepTree, visibleSteps } from './steps'

const OPEN_WHEN_FEW = 40

export const stepsView = ({
  spans = [],
  durationMs,
  spansLeftOut,
}: ReportTry): HTMLElement | null => {
  if (spansLeftOut) {
    return h(
      'section',
      { class: 'block' },
      h('h3', {}, 'Steps'),
      h('p', { class: 'quiet' }, `${spansLeftOut} steps were left out to keep the report small.`),
    )
  }
  if (spans.length === 0) return null

  const roots = stepTree(spans)
  const total = Math.max(1, durationMs, ...spans.map((span) => span.startMs + span.durationMs))
  const toggled = new Map<number, boolean>()
  const isOpen = (node: StepNode): boolean =>
    toggled.get(node.index) ?? (node.holdsFailure || spans.length <= OPEN_WHEN_FEW)
  const list = h('ol', { class: 'steps', role: 'list' })

  const rowOf = (node: StepNode): HTMLElement => {
    const { span, children, depth } = node
    const bar = h('i', { class: `bar kind-${span.kind} ${span.failed ? 'failed' : ''}` })
    bar.style.left = `${(span.startMs / total) * 100}%`
    bar.style.width = `${(span.durationMs / total) * 100}%`
    const name = h(
      'span',
      { class: 'step-name' },
      children.length > 0 ? chevron() : h('i', { class: 'no-chevron' }),
      h('span', { class: 'step-text' }, span.name),
    )
    name.style.paddingLeft = `${Math.min(depth, 8) * 0.8}rem`
    const contents = [
      name,
      h('span', { class: 'step-track', 'aria-hidden': 'true' }, bar),
      h('span', { class: 'step-time' }, formatDuration(span.durationMs)),
    ]
    const title = `${KIND_NAMES[span.kind]}, from ${formatDuration(span.startMs)}`
    return h(
      'li',
      { class: span.failed ? 'failed' : undefined },
      children.length > 0
        ? h(
            'button',
            {
              type: 'button',
              class: 'step',
              title,
              'aria-expanded': String(isOpen(node)),
              on: {
                click: () => {
                  toggled.set(node.index, !isOpen(node))
                  render(node.index)
                },
              },
            },
            ...contents,
          )
        : h('div', { class: 'step', title }, ...contents),
      span.error ? h('p', { class: 'step-error' }, span.error) : null,
    )
  }

  const render = (focus?: number): void => {
    const visible = visibleSteps(roots, isOpen)
    list.replaceChildren(...visible.map(rowOf))
    if (focus === undefined) return
    const at = visible.findIndex(({ index }) => index === focus)
    list.children[at]?.querySelector('button')?.focus()
  }
  render()

  const axis = h('div', { class: 'step-axis', 'aria-hidden': 'true' })
  const step = tickStep(total, 4)
  for (let at = 0; at < total * 0.9; at += step) {
    const tick = h('span', { class: 'tick' }, at === 0 ? '0' : formatDuration(at))
    tick.style.left = `${(at / total) * 100}%`
    axis.append(tick)
  }
  return h(
    'section',
    { class: 'block' },
    h('h3', {}, 'Steps'),
    h('div', { class: 'step-head' }, axis),
    list,
  )
}
