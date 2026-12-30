export interface SuiteInput {
  name: string
  paths: string[]
}

const UNNAMED_SUITE = 'Tests'

export const parseSuite = (value: string): { name: string; path: string } | null => {
  const [name = '', ...rest] = value.split('=')
  const path = rest.join('=').trim()
  return name.trim() && path ? { name: name.trim(), path } : null
}

export const suiteInputs = (
  files: readonly string[],
  suites: readonly string[],
): SuiteInput[] | string => {
  const pathsBySuite = new Map<string, string[]>()
  const addPaths = (name: string, paths: readonly string[]): void => {
    pathsBySuite.set(name, [...(pathsBySuite.get(name) ?? []), ...paths])
  }
  for (const value of suites) {
    const suite = parseSuite(value)
    if (!suite) return `--suite must be "<name>=<file, folder or glob>", not "${value}"`
    addPaths(suite.name, [suite.path])
  }
  if (files.length > 0) addPaths(UNNAMED_SUITE, files)
  if (pathsBySuite.size === 0) return 'name the result files, or pass --suite'
  return [...pathsBySuite].map(([name, paths]) => ({ name, paths }))
}

export const collect = (value: string, previous: string[]): string[] => [...previous, value]
