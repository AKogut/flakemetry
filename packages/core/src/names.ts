import { createHash } from 'node:crypto'

export const MAX_STORED_NAME_BYTES = 1_000

const DIGEST_LENGTH = 8

export const storedName = (name: string): string => {
  if (Buffer.byteLength(name) <= MAX_STORED_NAME_BYTES) return name
  const digest = createHash('sha256').update(name).digest('hex').slice(0, DIGEST_LENGTH)
  const ending = `… [${digest}]`
  let room = MAX_STORED_NAME_BYTES - Buffer.byteLength(ending)
  let start = ''
  for (const character of name) {
    room -= Buffer.byteLength(character)
    if (room < 0) break
    start += character
  }
  return `${start}${ending}`
}
