const MAX_ROOTS = 8
const FRAME = /^\s*at (?:async )?/
const PATH_START = /^(?:file:\/\/|\/|[a-z]:\/)/i
const SCHEME = /^file:\/\/(?:\/(?=[a-z]:\/))?/i
const SCHEMES_BEFORE = ['file:///', 'file://']
const STOPS_A_PATH = /[\s"'`()<>@=,;|]/
const ENDS_A_PATH = /^(?:[:)?\s"'`]|$)/
const INSIDE_A_PATH = /[\p{L}\p{N}_.~%+:/\\-]$/u

const slashed = (line: string): string =>
  line.replaceAll('\\', '/').replace(/\b[a-z]:\//g, (drive) => drive.toUpperCase())

const startsPath = (line: string, at: number): boolean => PATH_START.test(line.slice(at, at + 7))

const framePath = (line: string, start: number): string | null => {
  if (startsPath(line, start)) return line.slice(start)
  for (let open = line.indexOf('(', start); open !== -1; open = line.indexOf('(', open + 1)) {
    if (startsPath(line, open + 1)) return line.slice(open + 1)
  }
  return null
}

const pathAround = (line: string, at: number): string | null => {
  const first = line.length - line.trimStart().length
  if (startsPath(line, first)) return line.slice(first)
  let start = at
  while (start > 0 && !STOPS_A_PATH.test(line[start - 1]!)) start -= 1
  return startsPath(line, start) ? line.slice(start) : null
}

const before = (path: string, part: string, isWhole: boolean): string | null => {
  const at = path.indexOf(part)
  if (at <= 0) return null
  if (isWhole && !ENDS_A_PATH.test(path.slice(at + part.length, at + part.length + 1))) return null
  return path.slice(0, at).replace(SCHEME, '') || null
}

const relativeFile = (filePath: string | null | undefined): string | null => {
  const file = slashed(filePath ?? '').replace(/^(?:\.\/)+/, '')
  return file === '' || startsPath(file, 0) || file.startsWith('../') ? null : `/${file}`
}

export const checkoutRoots = (stack: string, filePath?: string | null): string[] => {
  const file = relativeFile(filePath)
  const roots = new Set<string>()
  for (const written of stack.split('\n')) {
    const line = slashed(written)
    const frame = FRAME.exec(line)
    const at = file ? line.indexOf(file) : -1
    const path = frame ? framePath(line, frame[0].length) : at === -1 ? null : pathAround(line, at)
    if (!path) continue
    const found = [file && before(path, file, true), before(path, '/node_modules/', false)]
    for (const root of found) if (root) roots.add(root)
  }
  return [...roots].sort((a, b) => a.length - b.length).slice(0, MAX_ROOTS)
}

const withoutRoot = (line: string, root: string): string => {
  const pieces = line.split(`${root}/`)
  const last = pieces.length - 1
  return pieces
    .map((piece, index) => {
      if (index === last) return piece
      const scheme = SCHEMES_BEFORE.find((name) => piece.endsWith(name)) ?? ''
      const start = piece.slice(0, piece.length - scheme.length)
      return INSIDE_A_PATH.test(start.slice(-2)) ? `${piece}${root}/` : start
    })
    .join('')
}

export const withoutCheckout = (text: string, roots: readonly string[]): string => {
  if (roots.length === 0) return text
  return text
    .split('\n')
    .map((written) => {
      const line = slashed(written)
      const relative = roots.reduce(withoutRoot, line)
      return relative === line ? written : relative
    })
    .join('\n')
}
