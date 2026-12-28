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

const isArtifactPath = (path: string): boolean => {
  const segments = path.toLowerCase().split(sep)
  return (
    !isAbsolute(path) &&
    segments[0] !== '..' &&
    !segments.includes('.git') &&
    !basename(path).startsWith('.')
  )
}

export const createArtifactFinder = (cwd: string): ((path: string) => string) => {
  const workspace = realpathSync(workspaceOf(cwd))
  return (path) => {
    const file = realpathSync(path)
    if (!isArtifactPath(relative(workspace, file)))
      throw new Error(`${path} is not an artifact of this workspace`)
    return file
  }
}

export const createArtifactReader = (cwd: string): ((path: string) => Uint8Array) => {
  const find = createArtifactFinder(cwd)
  return (path) => new Uint8Array(readFileSync(find(path)))
}
