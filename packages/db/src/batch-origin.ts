export interface BatchOrigin {
  commitSha: string | null
  ciRunId: string | null
  shardIndex: number | null
  shardTotal: number | null
  variant: string | null
}

const MAX_INTEGER = 2 ** 31 - 1

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

const position = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_INTEGER
    ? value
    : null

export const batchOrigin = (payload: unknown): BatchOrigin => {
  const resource = (payload as { resource?: Record<string, unknown> | null } | null)?.resource ?? {}
  return {
    commitSha: text(resource.commitSha),
    ciRunId: text(resource.ciRunId),
    shardIndex: position(resource.shardIndex),
    shardTotal: position(resource.shardTotal),
    variant: text(resource.variant),
  }
}
