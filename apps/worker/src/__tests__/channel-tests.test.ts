import { createPrismaClient, type Prisma } from '@flakemetry/db'
import {
  createDispatcher,
  type Dispatcher,
  type EmailSender,
  EVENT_HEADER,
  type Lookup,
  SIGNATURE_HEADER,
  verifyWebhook,
} from '@flakemetry/notify'
import { listChannels, requestChannelTest } from '@flakemetry/queries'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type ChannelTestOptions, createChannelTests, startChannelTests } from '../channel-tests'
import { createAttemptRecorder, createProjectChannelLoader } from '../channels'
import { createEventBus } from '../events'
import { startNotifications } from '../notify'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const DASHBOARD = 'https://flakemetry.example.com'
const PUBLIC_HOST = 'https://8.8.8.8'
const SECRET = 'whsec_only-the-receiver-knows'

let tenant = { orgId: '', projectId: '' }

const add = (state: Partial<Prisma.NotificationChannelUncheckedCreateInput> = {}) =>
  prisma.notificationChannel.create({
    data: { ...tenant, kind: 'slack', target: `${PUBLIC_HOST}/slack`, ...state },
  })

const read = (id: string) => prisma.notificationChannel.findUniqueOrThrow({ where: { id } })

const ask = async (channelId: string): Promise<void> => {
  await prisma.notificationChannel.update({
    where: { id: channelId },
    data: { testRequestedAt: null },
  })
  expect(await requestChannelTest(prisma, { projectId: tenant.projectId, channelId })).toBe(true)
}

const progressOf = async (id: string) =>
  (await listChannels(prisma, tenant.projectId)).find((channel) => channel.id === id)?.test

interface Received {
  url: string
  headers: Headers
  body: string
}

const receiver = (status = 200) => {
  const received: Received[] = []
  const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => {
    received.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: String(init?.body),
    })
    return new Response(null, { status })
  }) as unknown as typeof fetch
  return { received, fetchImpl }
}

const workerWith = (
  { fetchImpl, sendEmail }: { fetchImpl?: typeof fetch; sendEmail?: EmailSender },
  options: Partial<ChannelTestOptions> = {},
) => {
  const lookup: Lookup = async () => [{ address: '93.184.216.34', family: 4 }]
  const { sendTo } = createDispatcher({ channels: [], fetchImpl, lookup, sendEmail })
  const tests = createChannelTests(prisma, { sendTo, dashboardUrl: DASHBOARD, ...options })
  return async (): Promise<number> => {
    const taken = await tests.look()
    await tests.settled()
    return taken
  }
}

describe.skipIf(!hasDb)('testing a notification channel', () => {
  const realFetch = global.fetch

  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({
      data: {
        name: 'Acme',
        slug: `channel-tests-${Date.now()}`,
        projects: { create: { name: 'Web *shop*', slug: 'web' } },
      },
      select: { id: true, projects: { select: { id: true } } },
    })
    tenant = { orgId: org.id, projectId: org.projects[0]!.id }
  })

  afterEach(() => {
    global.fetch = realFetch
  })

  afterAll(async () => {
    await prisma.org.deleteMany()
    await prisma.$disconnect()
  })

  it.each(['slack', 'discord', 'teams', 'webhook'])(
    'sends a %s message that says what it is and for which project',
    async (kind) => {
      const { received, fetchImpl } = receiver()
      const { id } = await add({ kind, target: `${PUBLIC_HOST}/${kind}`, secret: SECRET })
      await ask(id)

      expect(await workerWith({ fetchImpl })()).toBe(1)

      expect(received).toHaveLength(1)
      const [{ url, body }] = received as [Received]
      expect(url).toBe(`${PUBLIC_HOST}/${kind}`)
      expect(body).toContain('Test message')
      expect(body).toContain('only a test')
      expect(body).toContain('`Web *shop*`')
      expect(body).toContain(`${DASHBOARD}/projects/${tenant.projectId}/settings/notifications`)
      expect(await read(id)).toMatchObject({ lastFailure: null, testState: null })
      expect((await read(id)).lastDeliveredAt).not.toBeNull()
    },
  )

  it('sends an email that says what it is and for which project', async () => {
    const sendEmail = vi.fn<EmailSender>(async () => ({ ok: true, status: 200 }))
    const { id } = await add({ kind: 'email', target: 'qa@acme.example.com' })
    await ask(id)

    await workerWith({ sendEmail })()

    const [to, { subject, text }] = sendEmail.mock.calls[0]!
    expect(to).toBe('qa@acme.example.com')
    expect(subject).toBe('[Flakemetry] Test message')
    expect(text).toContain('only a test')
    expect(text).toContain('Project: Web *shop*')
    expect(text).toContain('/settings/notifications')
    expect((await read(id)).lastDeliveredAt).not.toBeNull()
  })

  it('has no link without the address of the dashboard', async () => {
    const { received, fetchImpl } = receiver()
    await ask((await add({ kind: 'webhook', secret: SECRET })).id)

    await workerWith({ fetchImpl }, { dashboardUrl: null })()

    expect(JSON.parse(received[0]!.body)).toMatchObject({ url: null })
  })

  it('signs the test of a webhook and names it as no other event is named', async () => {
    const { received, fetchImpl } = receiver()
    const { id } = await add({ kind: 'webhook', secret: SECRET })
    await ask(id)
    await workerWith({ fetchImpl })()

    const [{ headers, body }] = received as [Received]
    const [, timestamp, signature] =
      /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers.get(SIGNATURE_HEADER) ?? '') ?? []
    expect(verifyWebhook(SECRET, Number(timestamp), body, String(signature))).toBe(true)
    expect(headers.get(EVENT_HEADER)).toBe('channel_test')
    expect(JSON.parse(body)).toMatchObject({
      event: 'channel_test',
      type: 'channel_test',
      projectId: tenant.projectId,
      projectName: 'Web *shop*',
    })
  })

  it('sends every test, whatever events the channel takes, and tells one from the next', async () => {
    const { received, fetchImpl } = receiver()
    const { id } = await add({ kind: 'webhook', secret: SECRET, events: ['rca_ready'] })
    const look = workerWith({ fetchImpl })

    await ask(id)
    await look()
    await ask(id)
    await look()

    const deliveries = received.map(({ headers }) => headers.get('x-flakemetry-delivery'))
    expect(deliveries).toHaveLength(2)
    expect(new Set(deliveries).size).toBe(2)
  })

  it('sends one message for one test when several workers look at once', async () => {
    const { received, fetchImpl } = receiver()
    const { id } = await add()
    const workers = Array.from({ length: 6 }, () => workerWith({ fetchImpl }))

    for (let test = 1; test <= 5; test += 1) {
      await ask(id)
      const taken = await Promise.all(workers.map((look) => look()))
      expect(taken.reduce((sum, count) => sum + count, 0)).toBe(1)
      expect(received).toHaveLength(test)
    }
  })

  it('stores why a test failed', async () => {
    const { id: gone } = await add()
    const { id: mailbox } = await add({ kind: 'email', target: 'qa@acme.example.com' })
    const { id: unsigned } = await add({ kind: 'webhook' })
    const { id: unknown } = await add({ kind: 'pager' })
    for (const id of [gone, mailbox, unsigned, unknown]) await ask(id)
    const { received, fetchImpl } = receiver(404)

    expect(await workerWith({ fetchImpl })()).toBe(4)

    expect(received).toHaveLength(1)
    const failureOf = async (id: string) => {
      const { lastFailure, lastDeliveredAt, lastAttemptAt, testState } = await read(id)
      expect({ lastDeliveredAt, testState }).toEqual({ lastDeliveredAt: null, testState: null })
      expect(lastAttemptAt).not.toBeNull()
      return lastFailure
    }
    expect(await failureOf(gone)).toBe('the server answered 404')
    expect(await failureOf(mailbox)).toBe('no SMTP settings on the worker')
    expect(await failureOf(unsigned)).toBe('the channel has no signing secret')
    expect(await failureOf(unknown)).toBe('this worker does not know this kind of channel')
  })

  it('answers a test before a slow server does, and corrects itself when it does', async () => {
    let arrive = (_attempt: { failure: null }): void => undefined
    const sendTo: Dispatcher['sendTo'] = () => new Promise((resolve) => (arrive = resolve))
    const { id } = await add()
    await ask(id)
    const looked = workerWith({}, { sendTo, answerWithinMs: 50 })()

    await vi.waitFor(async () =>
      expect(await read(id)).toMatchObject({
        lastFailure: 'no answer within 0.05 seconds',
        lastDeliveredAt: null,
        testState: null,
      }),
    )
    arrive({ failure: null })
    await looked

    expect((await read(id)).lastFailure).toBeNull()
    expect((await read(id)).lastDeliveredAt).not.toBeNull()
  })

  it('does not wait for a slow channel to test the next one', async () => {
    const { received, fetchImpl } = receiver()
    const { id: slow } = await add({ target: `${PUBLIC_HOST}/slow` })
    const { id: quick } = await add({ target: `${PUBLIC_HOST}/quick` })
    const tests = createChannelTests(prisma, {
      dashboardUrl: null,
      sendTo: (channel, event) =>
        channel.webhookUrl.endsWith('/slow')
          ? new Promise(() => undefined)
          : createDispatcher({ channels: [], fetchImpl }).sendTo(channel, event),
    })
    await ask(slow)
    await tests.look()
    await ask(quick)
    await tests.look()

    await vi.waitFor(async () => expect((await read(quick)).lastDeliveredAt).not.toBeNull())
    expect(received).toHaveLength(1)
    expect(await progressOf(slow)).toBe('waiting')
  })

  it('never sends a test twice when the worker that took it is gone', async () => {
    const { received, fetchImpl } = receiver()
    const { id } = await add()
    await ask(id)
    await createChannelTests(prisma, {
      dashboardUrl: null,
      sendTo: () => new Promise(() => undefined),
    }).look()
    expect(await progressOf(id)).toBe('waiting')

    await prisma.notificationChannel.update({
      where: { id },
      data: { testRequestedAt: new Date(Date.now() - 60_000) },
    })

    expect(await workerWith({ fetchImpl })()).toBe(0)
    expect(received).toEqual([])
    expect(await progressOf(id)).toBe('no result')
  })

  it('looks for tests by itself until it is stopped', async () => {
    const { received, fetchImpl } = receiver()
    const { id } = await add()
    const env = { FLAKEMETRY_DASHBOARD_URL: `${DASHBOARD}/` }
    const stop = startChannelTests(prisma, env, fetchImpl)
    try {
      await ask(id)
      await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5_000 })
      expect(received[0]?.body).toContain(`${DASHBOARD}/projects/`)
    } finally {
      await stop()
    }
    expect((await read(id)).lastDeliveredAt).not.toBeNull()

    await ask(id)
    await new Promise((resolve) => setTimeout(resolve, 2_500))
    expect(received).toHaveLength(1)
  }, 15_000)
})

describe.skipIf(!hasDb)('the state a real event leaves on a channel', () => {
  const realFetch = global.fetch

  beforeEach(async () => {
    await prisma.org.deleteMany()
    const org = await prisma.org.create({
      data: {
        name: 'Acme',
        slug: `channel-state-${Date.now()}`,
        projects: { create: { name: 'Web shop', slug: 'web' } },
      },
      select: { id: true, projects: { select: { id: true } } },
    })
    tenant = { orgId: org.id, projectId: org.projects[0]!.id }
  })

  afterEach(() => {
    global.fetch = realFetch
  })

  const emitWith = (
    recorder: ReturnType<typeof createAttemptRecorder>,
    env: Record<string, string> = {},
  ): void => {
    const events = createEventBus()
    startNotifications(
      events,
      env,
      createProjectChannelLoader(prisma),
      undefined,
      recorder,
      (url, init) => global.fetch(url, init),
    )
    events.emit('flaky.detected', {
      testIdentityId: 't1',
      projectId: tenant.projectId,
      title: 'logs in',
      params: null,
      suite: 'auth',
      filePath: 'e2e/login.spec.ts',
      score: 0.82,
    })
  }

  it('is a delivery or the reason of the failure, for channels that have a row', async () => {
    const { received, fetchImpl } = receiver()
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const answer = await fetchImpl(url as string, init)
      return String(url).endsWith('/gone') ? new Response(null, { status: 410 }) : answer
    }) as unknown as typeof fetch
    const { id: works } = await add()
    const { id: gone } = await add({ target: `${PUBLIC_HOST}/gone` })
    const { id: other } = await add({ events: ['rca_ready'] })

    emitWith(createAttemptRecorder(prisma), { FLAKEMETRY_SLACK_WEBHOOK: `${PUBLIC_HOST}/env` })

    await vi.waitFor(async () => {
      expect((await read(works)).lastDeliveredAt).not.toBeNull()
      expect((await read(gone)).lastFailure).toBe('the server answered 410')
    })
    expect(received.map(({ url }) => url)).toEqual([
      `${PUBLIC_HOST}/env`,
      `${PUBLIC_HOST}/slack`,
      `${PUBLIC_HOST}/gone`,
    ])
    expect((await read(gone)).lastDeliveredAt).toBeNull()
    expect((await read(other)).lastAttemptAt).toBeNull()
  })

  it('stops no message when it cannot be stored', async () => {
    const { received, fetchImpl } = receiver()
    global.fetch = fetchImpl
    await add()
    await add({ target: `${PUBLIC_HOST}/second` })
    const unreachable = createPrismaClient('postgresql://nobody@127.0.0.1:1/none')
    const store = vi.fn(createAttemptRecorder(unreachable))
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      emitWith(store)
      await vi.waitFor(() => expect(received).toHaveLength(2))
      const stored = await Promise.allSettled(store.mock.results.map(({ value }) => value))
      expect(stored.map(({ status }) => status)).toEqual(['rejected', 'rejected'])
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2))
    } finally {
      log.mockRestore()
      await unreachable.$disconnect()
    }
  })
})
