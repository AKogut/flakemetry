import { createHash } from 'node:crypto'
import { STATUS_CODES } from 'node:http'
import { stripVTControlCharacters } from 'node:util'

export interface ErrorSignatureResult {
  normalizedHash: string
  template: string
  stackTemplate: string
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

export const computeErrorSignature = (
  message: string,
  stack?: string | null,
): ErrorSignatureResult => {
  const template = normalize(message)
  const stackTemplate = stack ? normalize(withoutLibraryFrames(stack)).slice(0, 500) : ''
  const details = [comparedStatusCodes(message), stackTemplate].filter(Boolean)
  const basis = [template, ...details].join('\n')
  const normalizedHash = createHash('sha256').update(basis).digest('hex').slice(0, 40)
  return { normalizedHash, template, stackTemplate }
}
