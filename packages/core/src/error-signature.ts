import { createHash } from 'node:crypto'
import { STATUS_CODES } from 'node:http'
import { stripVTControlCharacters } from 'node:util'

import { checkoutRoots, withoutCheckout } from './checkout'

export interface ErrorSignatureResult {
  normalizedHash: string
  template: string
  stackTemplate: string
  formerHashes: string[]
}

export interface ErrorSignatureOptions {
  filePath?: string | null
}

const UUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g
const JAVA_OBJECT_ID = /(?<=[\w$;\]])@[0-9a-f]{5,8}(?![\w-]|\.\w)/g
const HEX_ID = /(?<![0-9a-zA-Z])(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{12,}(?![0-9a-zA-Z])/gi

const withoutHexIds = (input: string): string =>
  input.replace(UUID, '<uuid>').replace(JAVA_OBJECT_ID, '@N').replace(HEX_ID, 'N')

const normalize = (input: string): string =>
  input
    .replace(/0x[0-9a-fA-F]+/g, '0xN')
    .replace(UUID, '<uuid>')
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

const sign = (message: string, stack: string): Omit<ErrorSignatureResult, 'formerHashes'> => {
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
  const roots = stack ? checkoutRoots(stack, filePath) : []
  const local = [withoutCheckout(message, roots), withoutCheckout(kept, roots)] as const
  const signature = sign(withoutHexIds(local[0]), withoutHexIds(local[1]))
  const former = [sign(...local), sign(message, kept)].map((each) => each.normalizedHash)
  const formerHashes = [...new Set(former)].filter((hash) => hash !== signature.normalizedHash)
  return { ...signature, formerHashes }
}
