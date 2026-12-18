import { stripVTControlCharacters } from 'node:util'

const MAX_REASON_LENGTH = 300
const HIDDEN = '***'
const INGEST_TOKEN = /fmk_\w+/g
const BLANKS = /[\p{Cc}\s]+/gu

interface ContractIssue {
  path: PropertyKey[]
  message: string
}

const contractIssues = (error: unknown): ContractIssue[] => {
  const issues = (error as { issues?: unknown } | null)?.issues
  return Array.isArray(issues) ? (issues as ContractIssue[]) : []
}

const describe = (error: unknown): string => {
  const [issue, ...others] = contractIssues(error)
  if (issue) {
    const field = issue.path.length > 0 ? `${issue.path.map(String).join('.')}: ` : ''
    return `${field}${issue.message}${others.length > 0 ? `, and ${others.length} more` : ''}`
  }
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause as { message?: string; code?: string } | null | undefined
  const detail = cause?.message || cause?.code
  return [error.message || error.name, ...(detail ? [detail] : [])].join(': ')
}

export const withoutSecret = (text: string, secret: string): string => {
  const whole = secret.trim()
  const hidden = whole ? text.replaceAll(whole, HIDDEN) : text
  return hidden.replace(INGEST_TOKEN, HIDDEN)
}

export const reasonOf = (error: unknown): string =>
  stripVTControlCharacters(describe(error)).replace(BLANKS, ' ').trim().slice(0, MAX_REASON_LENGTH)

export const notice = (message: string): void => {
  process.stderr.write(`flakemetry: ${message}\n`)
}

export const recordSafely = (record: () => void): void => {
  try {
    record()
  } catch (error) {
    notice(`an event was not recorded (${reasonOf(error)})`)
  }
}

export const deliverSafely = async (deliver: () => Promise<void>): Promise<void> => {
  try {
    await deliver()
  } catch (error) {
    notice(`the run was not delivered (${reasonOf(error)})`)
  }
}
