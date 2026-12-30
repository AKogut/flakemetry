import addressparser from 'nodemailer/lib/addressparser'

export const MAX_TARGET_LENGTH = 4096
export const MAX_RECIPIENTS = 50

export const overLimit = (kind: string, target: string): string | null => {
  if (target.length > MAX_TARGET_LENGTH) {
    return `the address is longer than ${MAX_TARGET_LENGTH} characters`
  }
  return kind === 'email' && addressparser(target, { flatten: true }).length > MAX_RECIPIENTS
    ? `the channel has more than ${MAX_RECIPIENTS} recipients`
    : null
}
