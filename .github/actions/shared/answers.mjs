import { stripVTControlCharacters } from 'node:util'

const MAX_LINE_LENGTH = 300
const MAX_REFUSAL_BYTES = 1024 * 1024
const MAX_REFUSAL_MS = 2_000

const secrets = [process.env.FLAKEMETRY_TOKEN, process.env.GITHUB_TOKEN]
  .map((secret) => (secret ?? '').trim())
  .filter(Boolean)

const withoutSecrets = (text) =>
  secrets
    .reduce((rest, secret) => rest.replaceAll(secret, '***'), text)
    .replace(/(?:fmk|gh[a-z]|github_pat)_\w+/g, '***')

export const inOneLine = (value) =>
  stripVTControlCharacters(withoutSecrets(String(value)))
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .replaceAll('##[', '## [')
    .trim()

export const shortLine = (value) => inOneLine(value).slice(0, MAX_LINE_LENGTH)

export const speakerFor = (name) => (message) =>
  process.stdout.write(`${name}: ${inOneLine(message)}\n`)

const joined = (...texts) =>
  texts
    .map((text) => (typeof text === 'string' ? text.trim() : ''))
    .filter(Boolean)
    .join(': ')

const readShortBody = async (response) => {
  const reader = response.body?.getReader()
  if (!reader) return ''
  let timer
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), MAX_REFUSAL_MS)
  })
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), late])
      if (!next) return ''
      if (next.done) return Buffer.concat(chunks).toString('utf8')
      chunks.push(next.value)
      size += next.value.byteLength
      if (size > MAX_REFUSAL_BYTES) return ''
    }
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
    reader.cancel().catch(() => undefined)
  }
}

const parseRefusal = (body) => {
  try {
    return JSON.parse(body)
  } catch {
    return {
      error: /<Code>([^<]+)<\/Code>/.exec(body)?.[1],
      message: /<Message>([^<]+)<\/Message>/.exec(body)?.[1],
    }
  }
}

const describeIssue = (issue) =>
  typeof issue === 'string'
    ? issue
    : joined(issue?.path ?? issue?.field, issue?.message ?? issue?.code)

export const describeRefusal = async (response) => {
  const answer = parseRefusal(await readShortBody(response))
  const issues = [answer?.issues, answer?.errors].find(Array.isArray) ?? []
  const issue = describeIssue(issues[0])
  const others = issue && issues.length > 1 ? `, and ${issues.length - 1} more` : ''
  return shortLine(joined(String(response.status), answer?.error, answer?.message, issue + others))
}

export const describeFailure = (error) =>
  error?.name === 'TimeoutError'
    ? 'no answer in time'
    : shortLine(joined(error?.message, error?.cause?.code) || error)
