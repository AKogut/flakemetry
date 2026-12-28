type Child = Node | string | null | undefined | false
type Listener = (event: never) => void

export interface Props {
  class?: string
  on?: Record<string, Listener>
  style?: Record<string, string>
  [attribute: string]: unknown
}

const apply = (element: Element, { class: names, on, style, ...attributes }: Props): void => {
  if (names) element.setAttribute('class', names)
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue
    element.setAttribute(name, value === true ? '' : String(value))
  }
  for (const [name, listener] of Object.entries(on ?? {})) {
    element.addEventListener(name, listener as EventListener)
  }
  for (const [name, value] of Object.entries(style ?? {})) {
    ;(element as HTMLElement).style.setProperty(name, value)
  }
}

export const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag)
  apply(element, props)
  element.append(...children.filter((child): child is Node | string => Boolean(child)))
  return element
}

const SVG = 'http://www.w3.org/2000/svg'

export type Shape = readonly [tag: string, props: Props]

export const svg = (size: number, paths: readonly Shape[], names = ''): SVGElement => {
  const element = document.createElementNS(SVG, 'svg')
  apply(element, {
    class: names || undefined,
    viewBox: `0 0 ${size} ${size}`,
    'aria-hidden': 'true',
    focusable: 'false',
  })
  for (const [tag, props] of paths) {
    const shape = document.createElementNS(SVG, tag)
    apply(shape, props)
    element.append(shape)
  }
  return element
}

export const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const field = h('textarea', { class: 'offscreen', 'aria-hidden': 'true' })
    field.value = text
    document.body.append(field)
    field.select()
    const copied = document.execCommand('copy')
    field.remove()
    return copied
  }
}
