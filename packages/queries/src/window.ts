export const startOfWindow = (days: number, now: Date = new Date()): Date => {
  const start = new Date(now)
  start.setUTCHours(0, 0, 0, 0)
  start.setUTCDate(start.getUTCDate() - (days - 1))
  return start
}
