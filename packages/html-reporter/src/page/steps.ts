import type { ReportSpan } from '../data'

export interface StepNode {
  index: number
  span: ReportSpan
  depth: number
  children: StepNode[]
  holdsFailure: boolean
}

const MAX_DEPTH = 200

export const stepTree = (spans: readonly ReportSpan[]): StepNode[] => {
  const nodes = spans.map((span, index): StepNode => ({
    index,
    span,
    depth: 0,
    children: [],
    holdsFailure: Boolean(span.failed),
  }))
  const isUnder = (node: StepNode, child: number): boolean => {
    let parent = node.span.parent
    for (let depth = 0; parent !== undefined && depth < MAX_DEPTH; depth += 1) {
      if (parent === child) return true
      parent = spans[parent]?.parent
    }
    return parent !== undefined
  }

  const roots: StepNode[] = []
  for (const node of nodes) {
    const parent = node.span.parent === undefined ? undefined : nodes[node.span.parent]
    if (!parent || isUnder(node, node.index)) roots.push(node)
    else parent.children.push(node)
  }
  const settle = (level: StepNode[], depth: number): boolean => {
    level.sort((a, b) => a.span.startMs - b.span.startMs || a.index - b.index)
    let failed = false
    for (const node of level) {
      node.depth = depth
      node.holdsFailure = settle(node.children, depth + 1) || node.holdsFailure
      failed ||= node.holdsFailure
    }
    return failed
  }
  settle(roots, 0)
  return roots
}

export const visibleSteps = (
  roots: readonly StepNode[],
  isOpen: (node: StepNode) => boolean,
): StepNode[] =>
  roots.flatMap((node) => [node, ...(isOpen(node) ? visibleSteps(node.children, isOpen) : [])])
