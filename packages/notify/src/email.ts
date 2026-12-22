import { createTransport, type Transporter } from 'nodemailer'
import addressparser from 'nodemailer/lib/addressparser'

import { fieldsOf, type NotificationEvent } from './message'
import type { SendResult } from './notifier'
import { mailReason } from './reason'

export interface EmailMessage {
  subject: string
  text: string
}

export type EmailSender = (to: string, message: EmailMessage) => Promise<SendResult>

export const formatEmail = (event: NotificationEvent): EmailMessage => {
  const lines = [event.summary]
  const fields = fieldsOf(event)
  if (fields.length > 0) {
    lines.push('', ...fields.map((field) => `${field.label}: ${field.value}`))
  }
  if (event.url) lines.push('', event.url)
  return { subject: `[Flakemetry] ${event.heading}`, text: lines.join('\n') }
}

const EMAIL_PATTERN = /^[^\s@]+@([^\s@]+)$/

export const isEmailAddress = (value: string): boolean => {
  const domain = EMAIL_PATTERN.exec(value)?.[1]
  return domain !== undefined && domain.slice(1, -1).includes('.')
}

const RECIPIENT = /^[^\s@]+@[^\s@]+$/

export const reachesEveryRecipient = (target: string): boolean => {
  const recipients = addressparser(target, { flatten: true })
  return (
    recipients.length > 0 &&
    recipients.every(({ name, address }) => {
      const hidesAnother = name.includes('@') && !target.includes(`<${address}>`)
      return RECIPIENT.test(address) && !hidesAnother
    })
  )
}

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  user?: string
  pass?: string
  from: string
}

export const parseSmtpConfig = (env: Record<string, string | undefined>): SmtpConfig | null => {
  const host = env.FLAKEMETRY_SMTP_HOST
  const from = env.FLAKEMETRY_SMTP_FROM
  if (!host || !from) return null
  const parsedPort = Number(env.FLAKEMETRY_SMTP_PORT ?? 587)
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 587
  return {
    host,
    port,
    secure: env.FLAKEMETRY_SMTP_SECURE === 'true' || port === 465,
    user: env.FLAKEMETRY_SMTP_USER,
    pass: env.FLAKEMETRY_SMTP_PASS,
    from,
  }
}

const SMTP_LIMITS = { connectionTimeout: 10_000, greetingTimeout: 30_000, socketTimeout: 60_000 }

export const smtpOptions = (config: SmtpConfig, limits = SMTP_LIMITS) => ({
  host: config.host,
  port: config.port,
  secure: config.secure,
  ...limits,
  ...(config.user && config.pass ? { auth: { user: config.user, pass: config.pass } } : {}),
})

export const createSmtpSender = (
  config: SmtpConfig,
  // Injectable so the wrapper can be exercised without opening an SMTP connection.
  transport: Transporter = createTransport(smtpOptions(config)),
): EmailSender => {
  return async (to, message) => {
    try {
      await transport.sendMail({
        from: config.from,
        to,
        subject: message.subject,
        text: message.text,
      })
    } catch (error) {
      return { ok: false, status: 0, error: String(error), reason: mailReason(error) }
    }
    return { ok: true, status: 200 }
  }
}
