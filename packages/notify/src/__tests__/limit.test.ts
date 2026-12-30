import { describe, expect, it } from 'vitest'

import type { NotificationEvent } from '../message'
import { type Channel, createDispatcher, type SendResult } from '../notifier'
import { MAX_RECIPIENTS, MAX_TARGET_LENGTH } from '../target'

const sent: SendResult = { ok: true, status: 200 }

const flaky = (test: number, projectId = 'p1'): NotificationEvent => ({
  type: 'flaky_detected',
  projectId,
  heading: 'New flaky test detected',
  summary: `\`case ${test}\` is now flaky (score 0.82)`,
  url: `https://flakemetry.example.com/tests/${test}`,
  fields: [{ label: 'File', value: 'a.spec.ts' }],
  dedupeKey: `flaky_detected:${projectId}:${test}`,
})

const many = (count: number, projectId = 'p1'): NotificationEvent[] =>
  Array.from({ length: count }, (_, test) => flaky(test, projectId))

const channelsOf = (count: number): Channel[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `c${index}`,
    kind: 'slack',
    webhookUrl: `https://hooks.example.com/${index}`,
    types: ['flaky_detected'],
  }))

const heldSender = () => {
  const waiting: (() => void)[] = []
  const started: string[] = []
  return {
    started,
    answerOne: () => waiting.shift()!(),
    answerAll: () => waiting.splice(0).forEach((answer) => answer()),
    send: (url: string) => {
      started.push(url)
      return new Promise<SendResult>((resolve) => waiting.push(() => resolve(sent)))
    },
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('how many messages are on their way at once', () => {
  it('is five for one project, and the rest follows', async () => {
    const { started, answerOne, answerAll, send } = heldSender()
    const done = createDispatcher({ channels: channelsOf(12), send }).dispatch(flaky(1))
    await settle()
    expect(started).toHaveLength(5)

    answerOne()
    await settle()
    expect(started).toHaveLength(6)

    for (let round = 0; round < 3; round += 1) {
      answerAll()
      await settle()
    }
    await done
    expect(new Set(started).size).toBe(12)
  })

  it('leaves places for the other projects, and is twenty for all of them', async () => {
    const { started, answerAll, send } = heldSender()
    const { dispatch } = createDispatcher({ channels: channelsOf(12), send })

    const done = [1, 2, 3, 4, 5, 6].map((project) => dispatch(flaky(1, `p${project}`)))
    await settle()
    expect(started).toHaveLength(20)

    while (started.length < 72) {
      answerAll()
      await settle()
    }
    answerAll()
    await Promise.all(done)
  })

  it('counts a message that fails as done', async () => {
    const started: string[] = []
    const send = async (url: string): Promise<SendResult> => {
      started.push(url)
      throw new Error('no network')
    }

    await createDispatcher({ channels: channelsOf(12), send }).dispatch(flaky(1))

    expect(started).toHaveLength(12)
  })
})

describe('many events of one run', () => {
  const [channel] = channelsOf(1) as [Channel]

  const receiving = (kind: Channel['kind'], fails = false) => {
    const messages: string[] = []
    const answer = fails ? { ok: false, status: 500 } : sent
    const dispatcher = createDispatcher({
      channels: [{ ...channel, kind, secret: 'whsec_test' }],
      projectNameOf: async () => 'Web shop',
      projectUrlOf: (projectId) => `https://flakemetry.example.com/projects/${projectId}`,
      send: async (_url, payload) => {
        messages.push(JSON.stringify(payload))
        return answer
      },
      sendEmail: async (_to, message) => {
        messages.push(`${message.subject}\n${message.text}`)
        return answer
      },
      fetchImpl: (async (_url: unknown, init: { body: string }) => {
        messages.push(init.body)
        return new Response(null, { status: answer.status })
      }) as unknown as typeof fetch,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    })
    return { messages, ...dispatcher }
  }

  it.each(['slack', 'discord', 'teams', 'email', 'webhook'] as const)(
    'are one message in %s, with the count, the first ones and the project',
    async (kind) => {
      const { messages, dispatchAll } = receiving(kind)

      await dispatchAll(many(300))

      expect(messages).toHaveLength(1)
      for (const text of [
        '300 new flaky tests detected',
        '`case 0` is now flaky',
        '`case 4` is now flaky',
        'and 295 more',
        'Web shop',
        'https://flakemetry.example.com/projects/p1',
      ]) {
        expect(messages[0]).toContain(text)
      }
      expect(messages[0]).not.toContain('`case 5`')
    },
  )

  it('tell a signed webhook how many they are, and a single event has no count', async () => {
    const { messages, dispatchAll } = receiving('webhook')

    await dispatchAll(many(11))
    await dispatchAll([flaky(99)])

    const [digest, single] = messages.map((message) => JSON.parse(message))
    expect(digest).toMatchObject({
      event: 'flaky_detected',
      projectId: 'p1',
      count: 11,
      dedupeKey: 'flaky_detected:p1:0+10',
    })
    expect(single).not.toHaveProperty('count')
  })

  it('are separate messages up to ten', async () => {
    const { messages, dispatchAll } = receiving('slack')

    await dispatchAll(many(10))

    expect(messages).toHaveLength(10)
  })

  it('put every line of Teams into a paragraph of its own', async () => {
    const { messages, dispatchAll } = receiving('teams')

    await dispatchAll(many(12))

    const { body } = JSON.parse(messages[0]!).attachments[0].content
    expect(body.map(({ inlines }: { inlines: { text: string }[] }) => inlines[0]!.text)).toEqual([
      '12 new flaky tests detected',
      ...[0, 1, 2, 3, 4].map((test) => `\`case ${test}\` is now flaky (score 0.82)`),
      'and 7 more',
      'Project: ',
    ])
  })

  it('count as sent, so that none of them comes again within the window', async () => {
    const { messages, dispatch, dispatchAll } = receiving('slack')

    await dispatchAll(many(30))
    await dispatch(flaky(29))
    await dispatchAll([...many(30), flaky(30)])

    expect(messages).toHaveLength(2)
    expect(messages[1]).toContain('`case 30` is now flaky')
  })

  it('come again when their message did not arrive', async () => {
    const { messages, dispatchAll } = receiving('slack', true)

    await dispatchAll(many(30))
    await dispatchAll(many(30))

    expect(messages).toHaveLength(2)
    expect(messages[1]).toBe(messages[0])
  })
})

describe('a channel stored before targets had a limit', () => {
  const recipients = (count: number): string =>
    Array.from({ length: count }, (_, index) => `qa${index}@acme.com`).join(',')

  const attemptWith = async (kind: Channel['kind'], webhookUrl: string) => {
    const reached: string[] = []
    const take = async (to: string) => {
      reached.push(to)
      return sent
    }
    const { sendTo } = createDispatcher({ channels: [], send: take, sendEmail: take })
    const attempt = await sendTo({ id: 'c', kind, webhookUrl, types: [] }, flaky(1))
    return { ...attempt, reached: reached.length }
  }

  it('gets nothing, and the page can say why', async () => {
    expect(await attemptWith('email', recipients(MAX_RECIPIENTS + 1))).toEqual({
      failure: 'the channel has more than 50 recipients',
      reached: 0,
    })
    expect(
      await attemptWith('slack', `https://a.example/${'x'.repeat(MAX_TARGET_LENGTH)}`),
    ).toEqual({ failure: 'the address is longer than 4096 characters', reached: 0 })
  })

  it('still works within the limits', async () => {
    expect(await attemptWith('email', recipients(MAX_RECIPIENTS))).toEqual({
      failure: null,
      reached: 1,
    })
  })
})
