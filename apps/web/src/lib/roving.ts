export const nextPlace = (key: string, place: number, count: number): number | null => {
  if (count === 0) return null
  const last = count - 1
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, place - 1)
    case 'ArrowRight':
      return Math.min(last, place + 1)
    case 'Home':
      return 0
    case 'End':
      return last
    default:
      return null
  }
}
