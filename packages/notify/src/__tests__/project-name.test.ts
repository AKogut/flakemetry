import { describe, expect, it, vi } from 'vitest'

import { formatDiscord } from '../discord'
import { formatEmail } from '../email'
import type { NotificationEvent } from '../message'
import { type Channel, createDispatcher } from '../notifier'
import { formatSlack } from '../slack'
import { formatTeams } from '../teams'

const regressed: NotificationEvent = {
  type: 'suite_regressed',
  projectId: 'p1',
  heading: 'Suite health regression',
  summary: '`auth` fail rate rose to 40% (baseline 5%) across 20 executions',
  fields: [{ label: 'Suite', value: 'auth' }],
  dedupeKey: 'suite_regressed:p1:auth:2026-12-18',
}

const named: NotificationEvent = { ...regressed, projectName: 'Web *shop*' }

const slack: Channel = {
  id: 'slack',
  kind: 'slack',
  webhookUrl: 'https://hooks.slack.test/abc',
  types: ['suite_regressed'],
}

describe('a message of a named project', () => {
  it('has the project as its first field in Slack', () => {
    expect(formatSlack(named).blocks[2]).toMatchObject({
      fields: [{ text: '*Project*\n`Web *shop*`' }, { text: '*Suite*\nauth' }],
    })
  })

  it('has the project as its first field in Discord', () => {
    expect(formatDiscord(named).embeds[0]).toMatchObject({
      fields: [
        { name: 'Project', value: 'Web \\*shop\\*' },
        { name: 'Suite', value: 'auth' },
      ],
    })
  })

  it('has the project as its first field in Teams', () => {
    const lines = formatTeams(named).attachments[0]!.content.body.map((block) =>
      block.inlines.map((run) => run.text).join(''),
    )
    expect(lines.slice(2)).toEqual(['Project: Web *shop*', 'Suite: auth'])
  })

  it('has the project as its first detail in an email', () => {
    expect(formatEmail(named).text).toContain('\n\nProject: Web *shop*\nSuite: auth')
  })

  it('names the project when the event has no other details', () => {
    const bare: NotificationEvent = { ...named, fields: undefined }

    expect(formatEmail(bare).text).toContain('Project: Web *shop*')
    expect(formatSlack(bare).blocks[2]).toMatchObject({ fields: [{ type: 'mrkdwn' }] })
  })
})

describe('createDispatcher', () => {
  const send = vi.fn(async (_url: string, _payload: unknown) => ({ ok: true, status: 200 }))

  it('asks for the name once for all channels, and not for a message it leaves out', async () => {
    send.mockClear()
    const projectNameOf = vi.fn(async () => 'Web shop')
    const { dispatch } = createDispatcher({
      channels: [slack, { ...slack, id: 'other' }, { ...slack, id: 'off', types: ['rca_ready'] }],
      projectNameOf,
      send,
    })

    await dispatch(regressed)
    await dispatch(regressed)
    await dispatch({ ...regressed, type: 'ai_budget_spent', dedupeKey: 'budget' })

    expect(send).toHaveBeenCalledTimes(2)
    for (const [, payload] of send.mock.calls) expect(JSON.stringify(payload)).toContain('Web shop')
    expect(projectNameOf.mock.calls).toEqual([['p1']])
  })

  it.each([
    ['has no name', 0, async () => null],
    ['cannot be read', 1, async () => Promise.reject(new Error('the database is away'))],
  ])('still sends the message when the project %s', async (_, errors, projectNameOf) => {
    send.mockClear()
    const onError = vi.fn()

    await createDispatcher({ channels: [slack], projectNameOf, send, onError }).dispatch(regressed)

    expect(send.mock.calls).toEqual([[slack.webhookUrl, formatSlack(regressed)]])
    expect(onError).toHaveBeenCalledTimes(errors)
  })

  it('gives a signed webhook the name beside the id, and the fields it always had', async () => {
    const bodies: unknown[] = []
    const fetchImpl = (async (_url: unknown, init: { body: string }) => {
      bodies.push(JSON.parse(init.body))
      return new Response(null, { status: 200 })
    }) as unknown as typeof fetch

    await createDispatcher({
      channels: [{ ...slack, kind: 'webhook', webhookUrl: 'https://8.8.8.8/x', secret: 's' }],
      projectNameOf: async () => 'Web shop',
      fetchImpl,
    }).dispatch(regressed)

    expect(bodies).toEqual([
      { event: 'suite_regressed', ...regressed, projectId: 'p1', projectName: 'Web shop' },
    ])
  })
})
