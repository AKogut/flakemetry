import type { JunitExecution } from '@flakemetry/contracts'
import { plainErrorText } from '@flakemetry/core'

type Named = Pick<JunitExecution, 'filePath' | 'suite' | 'title' | 'params'>

export type PlainNames = <T extends Named>(execution: T) => T

export const hasSameNames = (a: Named, b: Named): boolean =>
  a.filePath === b.filePath &&
  a.suite === b.suite &&
  a.title === b.title &&
  JSON.stringify(a.params) === JSON.stringify(b.params)

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

export const plainNames = (): PlainNames => {
  const known = new Map<string, string>()
  const plain = (text: string): string => {
    const found = known.get(text)
    if (found !== undefined) return found
    const result = plainErrorText(text)
    known.set(text, result)
    return result
  }

  const plainParams = (params: Named['params']): Named['params'] => {
    if (!params) return params
    const entries = Object.entries(params).map(([key, value]) => {
      const text = `${key}=${JSON.stringify(value)}`
      const shown = plain(text)
      if (shown === text) return [key, value]
      const name = plain(key)
      return [name, shown.startsWith(`${name}=`) ? parsed(shown.slice(name.length + 1)) : shown]
    })
    return Object.fromEntries(entries) as Named['params']
  }

  return (execution) => ({
    ...execution,
    filePath: plain(execution.filePath),
    suite: plain(execution.suite),
    title: plain(execution.title),
    ...(execution.params ? { params: plainParams(execution.params) } : {}),
  })
}
