import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

import { isAbsolutePath } from '@flakemetry/contracts'

const realPathOf = (folder: string): string => {
  try {
    return realpathSync(folder)
  } catch {
    return folder
  }
}

export const reportFolders = (cwd: string, given = '.'): string[] => {
  const folder = isAbsolutePath(given) ? given : resolve(cwd, given)
  return [...new Set([folder, realPathOf(folder)])]
}
