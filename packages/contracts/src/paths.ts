const WINDOWS_ROOT = /^(?:[a-z]:[\\/]|\\\\)/i

export const isAbsolutePath = (path: string): boolean =>
  path.startsWith('/') || WINDOWS_ROOT.test(path)

const withSlashes = (path: string): string => path.replaceAll('\\', '/')

export const pathInside = (folder: string, path: string): string | null => {
  const isWindows = WINDOWS_ROOT.test(folder)
  const start = `${folder.replace(/(?<![\\/])[\\/]+$/, '')}/`
  const spelled = (text: string): string => (isWindows ? withSlashes(text).toLowerCase() : text)
  if (path.length <= start.length || !spelled(path).startsWith(spelled(start))) return null
  const inside = path.slice(start.length)
  return isWindows ? withSlashes(inside) : inside
}
