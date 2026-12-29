import type { ReportError } from '../data'

const LINE_BREAK = /\r\n?|\n/

export const belowHeadline = ({ headline, message }: ReportError): string => {
  const [first = '', ...rest] = message.split(LINE_BREAK)
  if (first.replace(/\s+/g, ' ').trim() !== headline) return message
  while (rest[0]?.trim() === '') rest.shift()
  return rest.join('\n').trimEnd()
}
