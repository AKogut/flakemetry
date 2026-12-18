const MAX_NAME = 300

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

export const clipPieces = (pieces: readonly string[], limit: number): string => {
  const whole = pieces.join('')
  if (whole.length <= limit) return whole
  let kept = ''
  for (const piece of pieces) {
    if (kept.length + piece.length >= limit) break
    kept += piece
  }
  return `${kept}…`
}

export const asCode = (text: string, limit = MAX_NAME): string =>
  `\`${clipPieces([...oneLine(text).replaceAll('`', "'")], limit)}\``
