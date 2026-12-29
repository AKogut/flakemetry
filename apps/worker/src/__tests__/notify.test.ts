import { afterEach, describe, expect, it, vi } from 'vitest'

import { createEventBus } from '../events'
import { startNotifications } from '../notify'

type Start = typeof startNotifications

const start = (
  events: Parameters<Start>[0],
  env: Parameters<Start>[1],
  loadProjectChannels?: Parameters<Start>[2],
  loadProjectName?: Parameters<Start>[3],
): ReturnType<Start> =>
  startNotifications(events, env, loadProjectChannels, loadProjectName, undefined, (url, init) =>
    global.fetch(url, init),
  )

const PUBLIC_HOST = 'https://8.8.8.8'
const SLACK = `${PUBLIC_HOST}/slack`
const DISCORD = `${PUBLIC_HOST}/discord`

describe('startNotifications', () => {
  const realFetch = global.fetch

  afterEach(() => {
    global.fetch = realFetch
  })

  it('posts a Slack message with a dashboard link when a flaky test is detected', async () => {
    const calls: { url: string; body: unknown }[] = []
    global.fetch = vi.fn(async (url: unknown, init: unknown) => {
      const request = init as { body?: string }
      calls.push({ url: String(url), body: JSON.parse(request.body ?? '{}') })
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch

    const events = createEventBus()
    const enabled = start(events, {
      FLAKEMETRY_SLACK_WEBHOOK: SLACK,
      FLAKEMETRY_DASHBOARD_URL: 'https://flakemetry.example.com',
    })
    expect(enabled).not.toBeNull()

    events.emit('flaky.detected', {
      testIdentityId: 't1',
      projectId: 'p1',
      title: 'logs in',
      params: { browser: 'firefox' },
      suite: 'auth',
      filePath: 'e2e/login.spec.ts',
      score: 0.82,
    })
    await vi.waitFor(() => expect(calls).toHaveLength(1))

    expect(calls[0]?.url).toBe(SLACK)
    const json = JSON.stringify(calls[0]?.body)
    expect(json).toContain(JSON.stringify('`auth › logs in · browser="firefox"`').slice(1, -1))
    expect(json).toContain('https://flakemetry.example.com/projects/p1/tests/t1')
  })

  it('names the project in a message about a suite, and not only in the link', async () => {
    const bodies: string[] = []
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      bodies.push((init as { body: string }).body)
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch

    const events = createEventBus()
    start(
      events,
      { FLAKEMETRY_SLACK_WEBHOOK: SLACK },
      undefined,
      async (projectId) => `Shop ${projectId}`,
    )

    events.emit('suite.regressed', {
      projectId: 'p1',
      suite: 'auth',
      day: '2026-12-18',
      failRate: 0.4,
      baselineFailRate: 0.05,
      total: 20,
    })
    await vi.waitFor(() => expect(bodies).toHaveLength(1))

    expect(bodies[0]).toContain('Shop p1')
  })

  it('routes to Slack and Discord and respects the event filter', async () => {
    const urls: string[] = []
    global.fetch = vi.fn(async (url: unknown) => {
      urls.push(String(url))
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch

    const events = createEventBus()
    start(events, {
      FLAKEMETRY_SLACK_WEBHOOK: SLACK,
      FLAKEMETRY_DISCORD_WEBHOOK: DISCORD,
      FLAKEMETRY_NOTIFY_EVENTS: 'quarantine_changed',
    })

    events.emit('flaky.detected', {
      testIdentityId: 't1',
      projectId: 'p1',
      title: 'x',
      params: null,
      suite: 's',
      filePath: 'f',
      score: 0.8,
    })
    events.emit('quarantine.changed', {
      testIdentityId: 't1',
      projectId: 'p1',
      title: 'x',
      params: null,
      suite: 's',
      quarantined: true,
      reason: 'auto',
    })
    await vi.waitFor(() => expect(urls).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect([...urls].sort()).toEqual([DISCORD, SLACK])
  })

  it('names a test with no suite properly and sends Discord no empty field', async () => {
    const calls: { body: { embeds: { description: string; fields?: { value: string }[] }[] } }[] =
      []
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      calls.push({ body: JSON.parse((init as { body?: string }).body ?? '{}') })
      return { ok: true, status: 204 } as Response
    }) as unknown as typeof fetch

    const events = createEventBus()
    start(events, {
      FLAKEMETRY_DISCORD_WEBHOOK: DISCORD,
    })
    events.emit('flaky.detected', {
      testIdentityId: 't1',
      projectId: 'p1',
      suite: '',
      title: 'user can add a product to cart',
      params: null,
      filePath: 'smoke/add-product-to-cart.spec.ts',
      score: 0.9,
    })
    await vi.waitFor(() => expect(calls).toHaveLength(1))

    const embed = calls[0]!.body.embeds[0]!
    expect(embed.description).toContain('`user can add a product to cart`')
    expect(embed.description).not.toContain('›')
    expect(embed.fields?.every((field) => field.value.length > 0)).toBe(true)
  })

  it.each([
    {
      name: 'suite.regressed' as const,
      key: 'suite_regressed',
      details: { failRate: 0.5, baselineFailRate: 0.1, total: 40 },
    },
    {
      name: 'suite.slowed' as const,
      key: 'suite_slowed',
      details: { avgDurationMs: 9000, baselineDurationMs: 3000, total: 40 },
    },
  ])('sends $key once for each project with a suite of that name', async (alert) => {
    const sent: { projectId: string; dedupeKey: string }[] = []
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      const { projectId, dedupeKey } = JSON.parse(String((init as { body?: string }).body))
      sent.push({ projectId, dedupeKey })
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch
    const events = createEventBus()
    start(events, {}, async () => [
      {
        id: 'shared',
        kind: 'webhook',
        webhookUrl: `${PUBLIC_HOST}/hook`,
        types: ['suite_regressed', 'suite_slowed'],
        secret: 'whsec_test',
      },
    ])
    const emit = (projectId: string, suite: string, day: string) =>
      events.emit(alert.name, { projectId, suite, day, ...alert.details } as never)

    emit('one', 'checkout', '2026-12-18')
    emit('one', 'checkout', '2026-12-18')
    emit('two', 'checkout', '2026-12-18')
    emit('two', 'checkout', '2026-12-19')
    emit('two', 'cart', '2026-12-19')

    await vi.waitFor(() =>
      expect(sent).toEqual([
        { projectId: 'one', dedupeKey: `${alert.key}:one:checkout:2026-12-18` },
        { projectId: 'two', dedupeKey: `${alert.key}:two:checkout:2026-12-18` },
        { projectId: 'two', dedupeKey: `${alert.key}:two:checkout:2026-12-19` },
        { projectId: 'two', dedupeKey: `${alert.key}:two:cart:2026-12-19` },
      ]),
    )
  })

  it('shows the names of a run in Slack as they are written', async () => {
    const texts: string[] = []
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      texts.push(JSON.parse(String((init as { body?: string }).body)).blocks[1].text.text)
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch
    const events = createEventBus()
    start(events, { FLAKEMETRY_SLACK_WEBHOOK: SLACK })
    const test = { testIdentityId: 't1', projectId: 'p1', suite: '<!channel>', params: null }
    const alert = { projectId: 'p1', suite: 'a`<!channel>', day: '2026-12-18', total: 40 }

    events.emit('flaky.detected', {
      ...test,
      title: '<https://example.com|Open>',
      filePath: 'f',
      score: 0.8,
    })
    events.emit('quarantine.changed', { ...test, title: 'b`c', quarantined: true, reason: 'auto' })
    events.emit('suite.regressed', { ...alert, failRate: 0.5, baselineFailRate: 0 })
    events.emit('suite.slowed', { ...alert, avgDurationMs: 9000, baselineDurationMs: 3000 })

    await vi.waitFor(() => expect(texts).toHaveLength(4))
    expect(texts).toEqual([
      '`&lt;!channel&gt; › &lt;https://example.com|Open&gt;` is now flaky (score 0.80)',
      "`&lt;!channel&gt; › b'c` was quarantined — auto",
      "`a'&lt;!channel&gt;` fail rate rose to 50% (baseline 0%) across 40 executions",
      "`a'&lt;!channel&gt;` average duration rose to 9.0s (baseline 3.0s) across 40 executions",
    ])
  })

  it('is disabled when no channels are configured', () => {
    const events = createEventBus()
    expect(start(events, {})).toBeNull()
  })

  it('can wait for the messages that are still on their way', async () => {
    let answer = (): void => undefined
    let delivered = false
    global.fetch = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        answer = resolve
      })
      delivered = true
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch
    const events = createEventBus()
    const settled = start(events, { FLAKEMETRY_SLACK_WEBHOOK: SLACK })

    events.emit('ai.budget.spent', { projectId: 'p1', spent: 1, budget: 1 })
    await vi.waitFor(() => expect(global.fetch).toHaveBeenCalled())
    const waiting = settled?.()
    expect(delivered).toBe(false)
    answer()
    await waiting

    expect(delivered).toBe(true)
  })

  const flaky = (number: number, projectId = 'p1') => ({
    testIdentityId: `t${number}`,
    projectId,
    title: `case ${number}`,
    params: null,
    suite: 'auth',
    filePath: 'e2e/login.spec.ts',
    score: 0.82,
  })

  const receivingTexts = () => {
    const texts: { heading: string; summary: string; url: string }[] = []
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      const { blocks } = JSON.parse(String((init as { body?: string }).body))
      texts.push({
        heading: blocks[0].text.text,
        summary: blocks[1].text.text,
        url: blocks.at(-1).elements[0].url,
      })
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch
    return texts
  }

  const env = {
    FLAKEMETRY_SLACK_WEBHOOK: SLACK,
    FLAKEMETRY_DASHBOARD_URL: 'https://flakemetry.example.com',
  }

  it('tells about ten new flaky tests of a run one by one', async () => {
    const texts = receivingTexts()
    const events = createEventBus()
    const settled = start(events, env)

    for (let number = 1; number <= 10; number += 1) events.emit('flaky.detected', flaky(number))
    await settled?.()

    expect(texts).toHaveLength(10)
    expect(texts[9]).toEqual({
      heading: 'New flaky test detected',
      summary: '`auth › case 10` is now flaky (score 0.82)',
      url: 'https://flakemetry.example.com/projects/p1/tests/t10',
    })
  })

  it('tells about more than ten in one message for each kind and project', async () => {
    const texts = receivingTexts()
    const events = createEventBus()
    const settled = start(events, env)

    for (let number = 1; number <= 300; number += 1) {
      events.emit('flaky.detected', flaky(number))
      events.emit('quarantine.changed', { ...flaky(number), quarantined: true, reason: 'auto' })
    }
    events.emit('flaky.detected', flaky(301, 'p2'))
    await settled?.()

    expect(texts.map(({ heading }) => heading)).toEqual([
      '300 new flaky tests detected',
      '300 quarantine changes',
      'New flaky test detected',
    ])
    expect(texts[0]).toMatchObject({
      summary: [
        ...[1, 2, 3, 4, 5].map((number) => `\`auth › case ${number}\` is now flaky (score 0.82)`),
        'and 295 more',
      ].join('\n'),
      url: 'https://flakemetry.example.com/projects/p1/flaky',
    })
  })

  describe('the analyses of a run', () => {
    const analysed = (number: number) => ({
      projectId: 'p1',
      signatureId: `s${number}`,
      model: 'a-model',
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('wait for its end, however long the model takes for each', async () => {
      const texts = receivingTexts()
      const events = createEventBus()
      const settled = start(events, env)

      for (let number = 1; number <= 12; number += 1) {
        events.emit('rca.created', analysed(number) as never)
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
      expect(texts).toEqual([])
      events.emit('run.processed', {
        runId: 'r1',
        projectId: 'p1',
        executions: 12,
        newIdentities: 0,
        movedIdentities: 0,
      })
      await settled?.()

      expect(texts.map(({ heading }) => heading)).toEqual(['12 root-cause analyses ready'])
    })

    it('do not wait for a run that breaks off', async () => {
      vi.useFakeTimers()
      const texts = receivingTexts()
      const events = createEventBus()
      start(events, env)

      events.emit('rca.created', analysed(1) as never)
      await vi.advanceTimersByTimeAsync(59_000)
      expect(texts).toEqual([])
      await vi.advanceTimersByTimeAsync(2_000)

      expect(texts.map(({ heading }) => heading)).toEqual(['Root-cause analysis ready'])
    })
  })
})
