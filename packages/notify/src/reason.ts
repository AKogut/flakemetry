const CODE = /^[A-Z][A-Z\d_]{1,60}$/

export const UNKNOWN_REASON = 'the message could not be sent'

export const NO_SMTP_REASON = 'no SMTP settings on the worker'

export const NO_SECRET_REASON = 'the channel has no signing secret'

export const PRIVATE_URL_REASON =
  'the address must start with https:// and must not name a private or reserved host or hold a password'

export const PRIVATE_HOST_REASON =
  'the host does not resolve, or resolves to a private or reserved address'

export const timeoutReason = (ms: number): string => `no answer within ${ms / 1000} seconds`

export const statusReason = (status: number): string =>
  status >= 300 && status < 400
    ? `the server answered ${status}, and redirects are not followed`
    : `the server answered ${status}`

const withCode = (text: string, error: unknown): string => {
  const { code, cause } = Object(error) as { code?: unknown; cause?: unknown }
  const known = [code, (Object(cause) as { code?: unknown }).code].find(
    (value) => typeof value === 'string' && CODE.test(value),
  )
  return known === undefined ? text : `${text} (${String(known)})`
}

export const connectionReason = (error: unknown): string => withCode('the connection failed', error)

const NO_MAIL_SERVER = ['ECONNECTION', 'EDNS', 'ESOCKET', 'ETLS']

export const mailReason = (error: unknown): string => {
  const { code, responseCode } = Object(error) as { code?: unknown; responseCode?: unknown }
  const refusedLogin = code === 'EAUTH'
  if (typeof responseCode === 'number') {
    return refusedLogin
      ? `the mail server refused the login with ${responseCode}`
      : `the mail server answered ${responseCode}`
  }
  if (refusedLogin) return 'the mail server refused the login'
  if (code === 'ETIMEDOUT') return 'no answer from the mail server'
  return NO_MAIL_SERVER.includes(String(code))
    ? withCode('the connection to the mail server failed', error)
    : withCode('the mail server did not take the message', error)
}
