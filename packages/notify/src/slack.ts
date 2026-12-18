import { fieldsOf, type NotificationEvent } from './message'
import { asCode, clipPieces, oneLine } from './names'

export interface SlackPayload {
  text: string
  blocks: unknown[]
}

const MAX_HEADER = 150
const MAX_TEXT = 3000
const MAX_FIELDS = 10
const MAX_FIELD = 2000
const MAX_VALUE = 300

const ENTITIES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

const FORMATTING = /[*_~`]|^>|:[^\s:]+:/

const escaped = (text: string, limit: number): string =>
  clipPieces(
    Array.from(text, (character) => ENTITIES[character] ?? character),
    limit,
  )

const mrkdwn = (text: string, limit: number) => ({
  type: 'mrkdwn',
  text: escaped(text, limit),
  verbatim: true,
})

const asWritten = (value: string): string => {
  const line = oneLine(value)
  return FORMATTING.test(line) ? asCode(line, MAX_VALUE) : clipPieces([...line], MAX_VALUE)
}

export const formatSlack = (event: NotificationEvent): SlackPayload => {
  const blocks: unknown[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: clipPieces([...event.heading], MAX_HEADER), emoji: true },
    },
    { type: 'section', text: mrkdwn(event.summary, MAX_TEXT) },
  ]

  const fields = fieldsOf(event)
  if (fields.length > 0) {
    blocks.push({
      type: 'section',
      fields: fields
        .slice(0, MAX_FIELDS)
        .map((field) => mrkdwn(`*${field.label}*\n${asWritten(field.value)}`, MAX_FIELD)),
    })
  }

  if (event.url) {
    blocks.push({
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'View in Flakemetry', emoji: true },
          url: event.url,
        },
      ],
    })
  }

  return { text: escaped(`${event.heading} — ${event.summary}`, MAX_TEXT), blocks }
}
