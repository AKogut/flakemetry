const LINE_BREAKS_AND_TABS = /[\t-\r\u0085\u2028\u2029]+/g
const INVISIBLE = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
const BRACKET_COMMAND = /##(?=[\w-]*\[)/g
const COLON_COMMAND = /^(\s*):(?=:)/

/** Text from a results file or a server on one line of a terminal or a CI log, as text only. */
export const printable = (text: string): string =>
  text
    .replace(LINE_BREAKS_AND_TABS, ' ')
    .replace(INVISIBLE, '\ufffd')
    .replace(BRACKET_COMMAND, '# #')
    .replace(COLON_COMMAND, '$1: ')

export const printableLines = (text: string): string => text.split('\n').map(printable).join('\n')

export const printableJson = (value: unknown, indent?: number): string =>
  JSON.stringify(value, null, indent).replaceAll('##', String.raw`#\u0023`)
