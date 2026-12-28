import { computeErrorSignature } from '@flakemetry/core'

export const groupBySameError = <Item>(
  items: readonly Item[],
  messageOf: (item: Item) => string | null,
  keyWithoutError: (item: Item) => string,
): Map<string, Item[]> => {
  const hashes = new Map<string, string>()
  const hashOf = (message: string): string => {
    const known = hashes.get(message)
    if (known) return known
    const hash = computeErrorSignature(message).normalizedHash
    hashes.set(message, hash)
    return hash
  }

  const groups = new Map<string, Item[]>()
  for (const item of items) {
    const message = messageOf(item)?.trim()
    const key = message ? hashOf(message) : keyWithoutError(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}
