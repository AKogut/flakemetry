const LABEL_GAP = 4

export type LabelSide = 'after' | 'before' | 'none'

export const labelSides = (
  ticks: readonly { x: number; width: number }[],
  axisWidth: number,
): LabelSide[] => {
  let taken = -Infinity
  return ticks.map(({ x, width }, index) => {
    if (x < taken) return 'none'
    if (x + width <= axisWidth) {
      taken = x + width + LABEL_GAP
      return 'after'
    }
    const isLast = index === ticks.length - 1
    if (!isLast || x - width < taken) return 'none'
    taken = x + LABEL_GAP
    return 'before'
  })
}
