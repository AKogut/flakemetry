import { fieldsOf, type NotificationEvent } from './message'

export interface TeamsTextRun {
  type: 'TextRun'
  text: string
  size?: 'medium'
  weight?: 'bolder'
}

export interface TeamsText {
  type: 'RichTextBlock'
  inlines: TeamsTextRun[]
}

export interface TeamsCard {
  $schema: string
  type: 'AdaptiveCard'
  version: string
  body: TeamsText[]
  actions?: { type: 'Action.OpenUrl'; title: string; url: string }[]
}

export interface TeamsPayload {
  type: 'message'
  attachments: {
    contentType: 'application/vnd.microsoft.card.adaptive'
    contentUrl: null
    content: TeamsCard
  }[]
}

const MAX_HEADING = 256
const MAX_SUMMARY = 1200
const MAX_FIELDS = 10
const MAX_FIELD_LABEL = 64
const MAX_FIELD_VALUE = 200

const clip = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '')}…`

const textOf = (...inlines: Omit<TeamsTextRun, 'type'>[]): TeamsText => ({
  type: 'RichTextBlock',
  inlines: inlines.map((run) => ({ type: 'TextRun', ...run })),
})

export const formatTeams = (event: NotificationEvent): TeamsPayload => {
  const fields = fieldsOf(event)
    .filter((field) => field.label.trim().length > 0 && field.value.trim().length > 0)
    .slice(0, MAX_FIELDS)

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.2',
          body: [
            textOf({ text: clip(event.heading, MAX_HEADING), size: 'medium', weight: 'bolder' }),
            ...clip(event.summary, MAX_SUMMARY)
              .split('\n')
              .map((text) => textOf({ text })),
            ...fields.map((field) =>
              textOf(
                { text: `${clip(field.label, MAX_FIELD_LABEL)}: `, weight: 'bolder' },
                { text: clip(field.value, MAX_FIELD_VALUE) },
              ),
            ),
          ],
          ...(event.url
            ? { actions: [{ type: 'Action.OpenUrl', title: 'View in Flakemetry', url: event.url }] }
            : {}),
        },
      },
    ],
  }
}
