import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

const workspaceOf = (directory: string): string => {
  let candidate = directory
  while (!existsSync(join(candidate, '.git'))) {
    const parent = dirname(candidate)
    if (parent === candidate) return directory
    candidate = parent
  }
  return candidate
}

export const OUTSIDE_WORKSPACE = 'it is outside the workspace'

const whyNotAnArtifact = (path: string): string | null => {
  const segments = path.toLowerCase().split(sep)
  if (isAbsolute(path) || segments[0] === '..') return OUTSIDE_WORKSPACE
  if (segments.includes('.git') || basename(path).startsWith('.')) return 'it is a hidden file'
  return null
}

export const createArtifactFinder = (cwd: string): ((path: string) => string) => {
  const workspace = realpathSync(workspaceOf(cwd))
  return (path) => {
    const file = realpathSync(path)
    const refusal = whyNotAnArtifact(relative(workspace, file))
    if (refusal) throw new Error(refusal)
    return file
  }
}

export const createArtifactReader = (cwd: string): ((path: string) => Uint8Array) => {
  const find = createArtifactFinder(cwd)
  return (path) => new Uint8Array(readFileSync(find(path)))
}
