export const inlineCode = (text: string): string =>
  `\`${text.replaceAll('`', '').replace(/\s+/g, ' ')}\``

export const insideCell = (code: string): string => code.replace(/(?<!\\)(\\*)\|/g, '$1$1\\|')

export const codeCell = (text: string): string => insideCell(inlineCode(text))
