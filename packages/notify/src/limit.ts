export type Limit = <Result>(key: string, task: () => Promise<Result>) => Promise<Result>

export const createLimit = (total: number, perKey: number): Limit => {
  const waiting: { key: string; start: () => void }[] = []
  const running = new Map<string, number>()
  let taken = 0

  const count = (key: string, change: 1 | -1): void => {
    taken += change
    const left = (running.get(key) ?? 0) + change
    if (left > 0) running.set(key, left)
    else running.delete(key)
  }

  const startNext = (): void => {
    if (taken >= total) return
    const next = waiting.findIndex(({ key }) => (running.get(key) ?? 0) < perKey)
    if (next < 0) return
    const [{ key, start }] = waiting.splice(next, 1) as [(typeof waiting)[number]]
    count(key, 1)
    start()
  }

  return async (key, task) => {
    await new Promise<void>((start) => {
      waiting.push({ key, start })
      startNext()
    })
    try {
      return await task()
    } finally {
      count(key, -1)
      startNext()
    }
  }
}
