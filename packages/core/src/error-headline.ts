import { stripVTControlCharacters } from 'node:util'

import { computeErrorSignature } from './error-signature'
import { scrubText } from './scrub'

const ENCODED_LINE_BREAK = /&#(?:10|13|x0*[ad]);/gi

export const plainErrorText = (text: string): string =>
  scrubText(stripVTControlCharacters(text).replace(ENCODED_LINE_BREAK, '\n'))

export const errorHeadline = (message: string): string | null => {
  const lines = plainErrorText(message).split(/[\r\n]+/)
  return lines.map((line) => line.replace(/\s+/g, ' ').trim()).find((line) => line !== '') ?? null
}

export const isSameError = (one: string, other: string): boolean =>
  computeErrorSignature(one).normalizedHash === computeErrorSignature(other).normalizedHash
