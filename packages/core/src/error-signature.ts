import { createHash } from 'node:crypto'
import { STATUS_CODES } from 'node:http'
import { stripVTControlCharacters } from 'node:util'

import { checkoutRoots, withoutCheckout } from './checkout'

export interface ErrorSignatureResult {
  normalizedHash: string
  template: string
  stackTemplate: string
  formerHash: string | null
}

export interface ErrorSignatureOptions {
  filePath?: string | null
}

const normalize = (input: string): string =>
  input
    .replace(/0x[0-9a-fA-F]+/g, '0xN')
    .replace(
      /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g,
      '<uuid>',
    )
    .replace(/"[^"]*"|'[^']*'/g, '<str>')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')
    .trim()

const COMPARED_NUMBERS =
  /(?:expected|assert)\D{0,40}?(?<![\w.:-])(\d{3})(?!\w|[.:]\d)\D{1,40}(?<![\w.:-])(\d{3})(?!\w|[.:]\d)/i

const comparedStatusCodes = (message: string): string => {
  const [, first, second] = COMPARED_NUMBERS.exec(stripVTControlCharacters(message)) ?? []
  if (!first || !second) return ''
  return STATUS_CODES[first] && STATUS_CODES[second] ? `${first} ${second}` : ''
}

const FRAME = /^\s*at /
const LIBRARY_FRAME = /^\s*at .*[\\/]node_modules[\\/]/
const RUNTIME_FRAME = /^\s*at .*(?:node:|<anonymous>\)?$)/

const withoutLibraryFrames = (stack: string): string => {
  const kept = stack.split('\n').filter((line) => !LIBRARY_FRAME.test(line))
  const hasOwnFrame = kept.some((line) => FRAME.test(line) && !RUNTIME_FRAME.test(line))
  return hasOwnFrame ? kept.join('\n') : stack
}

const sign = (message: string, stack: string): Omit<ErrorSignatureResult, 'formerHash'> => {
  const template = normalize(message)
  const stackTemplate = normalize(stack).slice(0, 500)
  const details = [comparedStatusCodes(message), stackTemplate].filter(Boolean)
  const basis = [template, ...details].join('\n')
  const normalizedHash = createHash('sha256').update(basis).digest('hex').slice(0, 40)
  return { normalizedHash, template, stackTemplate }
}

export const computeErrorSignature = (
  message: string,
  stack?: string | null,
  { filePath }: ErrorSignatureOptions = {},
): ErrorSignatureResult => {
  const kept = stack ? withoutLibraryFrames(stack) : ''
  const former = sign(message, kept)
  const roots = stack ? checkoutRoots(stack, filePath) : []
  if (roots.length === 0) return { ...former, formerHash: null }
  const signature = sign(withoutCheckout(message, roots), withoutCheckout(kept, roots))
  const isSame = signature.normalizedHash === former.normalizedHash
  return { ...signature, formerHash: isSame ? null : former.normalizedHash }
}
