import { describe, expect, it } from 'vitest'

import { formatDiscord } from '../discord'
import type { NotificationEvent } from '../message'
import { asCode } from '../names'
import { formatSlack } from '../slack'

const flakyEvent: NotificationEvent = {
  type: 'flaky_detected',
  projectId: 'p1',
  heading: 'New flaky test detected',
  summary: '`auth › logs in` is now flaky (score 0.82)',
  url: 'https://flakemetry.example.com/p1/tests/t1',
  fields: [
    { label: 'Suite', value: 'auth' },
    { label: 'Score', value: '0.82' },
  ],
  dedupeKey: 'flaky_detected:t1',
}

const LONG = '<'.repeat(5_000)

const named = (name: string): NotificationEvent => ({
  ...flakyEvent,
  summary: `${asCode(name)} is now flaky`,
  fields: [{ label: 'Suite', value: name }],
})

interface SlackText {
  type: string
  text: string
  verbatim?: boolean
}

const slackTexts = (event: NotificationEvent) => {
  const payload = formatSlack(event)
  const [header, summary, fields, actions] = payload.blocks as [
    { text: SlackText },
    { text: SlackText },
    { fields: SlackText[] },
    { elements: { url: string }[] },
  ]
  return { text: payload.text, header, summary: summary.text, fields: fields.fields, actions }
}

describe('names in Slack', () => {
  it.each([
    ['<!channel>', '&lt;!channel&gt;'],
    ['<https://example.com|Open>', '&lt;https://example.com|Open&gt;'],
    ['a < b && c > d', 'a &lt; b &amp;&amp; c &gt; d'],
    ['&lt;b&gt;', '&amp;lt;b&amp;gt;'],
  ])('shows %s as it is written', (name, escaped) => {
    const { text, summary, fields } = slackTexts(named(name))

    expect(summary.text).toBe(`\`${escaped}\` is now flaky`)
    expect(text).toBe(`New flaky test detected — \`${escaped}\` is now flaky`)
    expect(fields[0]?.text).toBe(`*Suite*\n${escaped}`)
  })

  it('does not turn a word into a mention, a channel or a link', () => {
    const { summary, fields } = slackTexts(named('@here #general https://example.com'))

    expect([summary, ...fields].map(({ type, verbatim }) => ({ type, verbatim }))).toEqual([
      { type: 'mrkdwn', verbatim: true },
      { type: 'mrkdwn', verbatim: true },
    ])
  })

  it.each(['*all* tests', 'e2e/_smoke_/a.ts', '~old~', ':tada: party', '> quoted'])(
    'keeps the formatting characters of %s',
    (name) => {
      const { fields } = slackTexts(named(name))

      expect(fields[0]?.text).toBe(`*Suite*\n\`${name.replaceAll('>', '&gt;')}\``)
    },
  )

  it('keeps a name with a backtick in one piece', () => {
    const { summary, fields } = slackTexts(named('opens `cart`\n*now*'))

    expect(summary.text).toBe("`opens 'cart' *now*` is now flaky")
    expect(fields[0]?.text).toBe("*Suite*\n`opens 'cart' *now*`")
  })

  it('leaves the link of the button alone', () => {
    const url = 'https://flakemetry.example.com/projects/p1/tests/t1?a=1&b=2'

    expect(slackTexts({ ...flakyEvent, url }).actions.elements[0]?.url).toBe(url)
  })

  it('stays within the limits of Slack and never cuts an escaped character', () => {
    const { text, header, summary, fields } = slackTexts({
      ...flakyEvent,
      heading: 'h'.repeat(500),
      summary: `a${LONG}`,
      fields: Array.from({ length: 12 }, () => ({ label: 'Suite', value: LONG })),
    })

    expect(header.text.text).toHaveLength(150)
    expect(text.length).toBeLessThanOrEqual(3_000)
    expect(summary.text.length).toBeLessThanOrEqual(3_000)
    expect(summary.text).toMatch(/^a(&lt;){700,}…$/)
    expect(fields).toHaveLength(10)
    for (const field of fields) {
      expect(field.text.length).toBeLessThanOrEqual(2_000)
      expect(field.text).toMatch(/^\*Suite\*\n(&lt;)+…$/)
    }
  })

  it('cuts a long name and keeps the rest of the sentence', () => {
    const { summary } = slackTexts(named(`${'😀'.repeat(400)}`))

    expect(summary.text).toMatch(/^`(😀)+…` is now flaky$/u)
  })
})

describe('names in Discord', () => {
  const embedOf = (event: NotificationEvent) =>
    formatDiscord(event).embeds[0] as { description: string; fields: { value: string }[] }

  it.each([
    ['[Open](https://example.com)', '\\[Open\\](https://example.com)'],
    ['<@123> and <https://example.com>', '\\<@123\\> and \\<https://example.com\\>'],
    ['*all* _old_ ~x~ ||y|| `z`', '\\*all\\* \\_old\\_ \\~x\\~ \\|\\|y\\|\\| \\`z\\`'],
    ['# big', '\\# big'],
    ['a\\[b', 'a\\\\\\[b'],
  ])('shows %s as it is written', (name, escaped) => {
    expect(embedOf(named(name)).fields[0]?.value).toBe(escaped)
  })

  it('keeps a name with a backtick inside the code of the summary', () => {
    expect(embedOf(named('a` [Open](https://example.com) `b')).description).toBe(
      "`a' [Open](https://example.com) 'b` is now flaky",
    )
  })

  it('never cuts an escaped character', () => {
    const value = embedOf(named('['.repeat(400))).fields[0]!.value

    expect(value.length).toBeLessThanOrEqual(300)
    expect(value).toMatch(/^(\\\[)+…$/)
  })
})
