import { randomUUID } from 'node:crypto'

import type { LlmProvider, LlmRequest, LlmResult } from '@flakemetry/ai'
import type { IngestRunBatch } from '@flakemetry/contracts'
import { createPrismaClient, IngestionQueue } from '@flakemetry/db'
import { startOfUtcDay, tokensSpentSince } from '@flakemetry/queries'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createEventBus, type DomainEventMap } from '../events'
import { createProviderPause, type ProviderPause } from '../provider-pause'
import {
  type FailureRecord,
  processFailures,
  waitAfterFailedRequests,
  waitAfterUnusedAnswers,
} from '../rca'
import { createWorker } from '../runner'

const hasDb = Boolean(process.env.DATABASE_URL)
const prisma = createPrismaClient()

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const TODAY = new Date(startOfUtcDay(new Date()).getTime() + DAY_MS / 2)
const after = (ms: number): Date => new Date(TODAY.getTime() + ms)

const READABLE =
  '{"summary":"s","likelyCause":"slow upstream","suggestedAction":"a","confidence":0.6}'
const UNREADABLE = 'I cannot say.'
const TOKENS = 1_000

const answering = (text: string | (() => string)) =>
  ({
    name: 'fake',
    model: 'fake-model',
    complete: vi.fn(async () => ({
      text: typeof text === 'string' ? text : text(),
      inputTokens: TOKENS - 100,
      outputTokens: 100,
    })),
  }) satisfies LlmProvider

const down = () =>
  ({
    name: 'fake',
    model: 'fake-model',
    complete: vi.fn(async (): Promise<LlmResult> => {
      throw new Error('status 503')
    }),
  }) satisfies LlmProvider

const WORDS = ['alpha', 'bravo', 'carrot', 'delta', 'ember', 'falcon', 'garden', 'harbor', 'island']
const messageOf = (index: number): string =>
  `The ${WORDS[index]} never showed up beside the ${WORDS[(index + 4) % WORDS.length]}`

describe.skipIf(!hasDb)('a failure that comes back without an analysis', () => {
  beforeEach(async () => {
    await prisma.org.deleteMany()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const seed = async () => {
    const slug = `acme-${randomUUID()}`
    const org = await prisma.org.create({ data: { name: 'Acme', slug } })
    const project = await prisma.project.create({ data: { orgId: org.id, name: 'Web', slug } })
    return { orgId: org.id, projectId: project.id }
  }
  type Tenant = Awaited<ReturnType<typeof seed>>

  const failuresOf = async (
    tenant: Tenant,
    messages: readonly string[],
  ): Promise<FailureRecord[]> => {
    const run = await prisma.run.create({
      data: {
        ...tenant,
        idempotencyKey: randomUUID(),
        commitSha: 'abc1234',
        branch: 'main',
        ciProvider: 'github_actions',
        trigger: 'push',
        status: 'failed',
        startedAt: TODAY,
      },
    })
    const failures: FailureRecord[] = []
    for (const errorMessage of messages) {
      const test = { filePath: 'e2e/a.spec.ts', suite: 'a', title: errorMessage }
      const identity = await prisma.testIdentity.upsert({
        where: {
          projectId_fingerprint: { projectId: tenant.projectId, fingerprint: errorMessage },
        },
        create: { ...tenant, ...test, fingerprint: errorMessage },
        update: {},
      })
      const { id: executionId } = await prisma.testExecution.create({
        data: {
          ...tenant,
          runId: run.id,
          testIdentityId: identity.id,
          attempt: 1,
          status: 'fail',
          durationMs: 10,
          errorMessage,
          startedAt: TODAY,
        },
      })
      failures.push({ ...test, executionId, errorType: 'Error', errorMessage, errorStack: null })
    }
    return failures
  }

  interface RunOptions {
    provider: LlmProvider
    messages?: readonly string[]
    now?: Date
    budget?: number
    deadline?: Date
    pause?: ProviderPause
    onBudgetSpent?: (event: DomainEventMap['ai.budget.spent']) => void
  }

  const run = async (
    tenant: Tenant,
    {
      provider,
      messages = [messageOf(0)],
      now = TODAY,
      budget = 1_000_000,
      deadline,
      pause,
      onBudgetSpent,
    }: RunOptions,
  ): Promise<void> => {
    const events = createEventBus()
    if (onBudgetSpent) events.on('ai.budget.spent', onBudgetSpent)
    await processFailures(
      prisma,
      {
        ...tenant,
        now,
        provider,
        aiEnabled: true,
        dailyTokenBudget: budget,
        events,
        deadline,
        providerPause: pause,
      },
      await failuresOf(tenant, messages),
    )
  }

  const analysed = (tenant: Tenant) => prisma.rcaReport.count({ where: tenant })
  const spentToday = ({ projectId }: Tenant) =>
    tokensSpentSince(prisma, projectId, startOfUtcDay(TODAY))

  it('is analysed once the provider is back', async () => {
    const tenant = await seed()
    await run(tenant, { provider: down() })
    expect(await analysed(tenant)).toBe(0)

    const back = answering(READABLE)
    await run(tenant, { provider: back })
    expect(await analysed(tenant)).toBe(1)

    await run(tenant, { provider: back })
    expect(back.complete).toHaveBeenCalledTimes(1)
  })

  it('is analysed the day after the budget was spent', async () => {
    const tenant = await seed()
    const messages = [messageOf(0), messageOf(1), messageOf(2)]
    const provider = answering(READABLE)

    await run(tenant, { provider, messages, budget: TOKENS })
    await run(tenant, { provider, messages, budget: TOKENS })
    expect(await analysed(tenant)).toBe(1)

    await run(tenant, { provider, messages, budget: 10 * TOKENS, now: after(DAY_MS) })
    expect(await analysed(tenant)).toBe(3)
  })

  it('is analysed when the job before had no time left', async () => {
    const tenant = await seed()
    const provider = answering(READABLE)
    await run(tenant, { provider, deadline: new Date(Date.now() - 1) })
    expect(provider.complete).not.toHaveBeenCalled()

    await run(tenant, { provider })
    expect(await analysed(tenant)).toBe(1)
  })

  it('waits behind the failures that are new in the run', async () => {
    const tenant = await seed()
    await run(tenant, { provider: down(), messages: [messageOf(0)] })
    const provider = answering(READABLE)

    await run(tenant, { provider, messages: [messageOf(0), messageOf(1)], budget: TOKENS })

    const reports = await prisma.rcaReport.findMany({
      where: tenant,
      select: { signature: { select: { sampleMessage: true } } },
    })
    expect(reports.map(({ signature }) => signature.sampleMessage)).toEqual([messageOf(1)])
  })

  it('announces a spent budget only when something is left to analyse', async () => {
    const tenant = await seed()
    const provider = answering(READABLE)
    const announced = vi.fn()
    const later = after(60 * MINUTE_MS)
    await run(tenant, { provider, budget: TOKENS, onBudgetSpent: announced })
    await run(tenant, { provider, budget: TOKENS, onBudgetSpent: announced, now: later })
    expect(announced).not.toHaveBeenCalled()

    const messages = [messageOf(0), messageOf(1)]
    await run(tenant, { provider, messages, budget: TOKENS, onBudgetSpent: announced, now: later })
    expect(announced).toHaveBeenCalledWith(
      expect.objectContaining({ spent: TOKENS, budget: TOKENS }),
    )
  })

  describe('when the answer cannot be read', () => {
    it('counts the tokens of every answer against the budget', async () => {
      const tenant = await seed()
      const provider = answering(UNREADABLE)
      const messages = WORDS.map((_, index) => messageOf(index))
      const announced = vi.fn()

      await run(tenant, { provider, messages, budget: 2 * TOKENS, onBudgetSpent: announced })

      expect(provider.complete).toHaveBeenCalledTimes(2)
      expect(await spentToday(tenant)).toBe(2 * TOKENS)
      expect(announced).toHaveBeenCalledTimes(1)
      expect(await prisma.rcaUnusedAnswer.findFirstOrThrow({ where: tenant })).toMatchObject({
        llmModel: 'fake-model',
        promptVersion: expect.stringMatching(/^v\d+$/),
        tokenCost: TOKENS,
      })
    })

    it('asks again after one day, then two, and not with every run', async () => {
      const tenant = await seed()
      const provider = answering(UNREADABLE)
      const at = (now: Date) => run(tenant, { provider, now })

      await at(TODAY)
      await at(after(MINUTE_MS))
      await at(after(DAY_MS - 1))
      expect(provider.complete).toHaveBeenCalledTimes(1)

      await at(after(DAY_MS))
      expect(provider.complete).toHaveBeenCalledTimes(2)

      await at(after(3 * DAY_MS - 1))
      expect(provider.complete).toHaveBeenCalledTimes(2)
      await at(after(3 * DAY_MS))
      expect(provider.complete).toHaveBeenCalledTimes(3)
    })

    it('never waits longer than a week', () => {
      const days = [1, 2, 3, 4, 5, 40].map((count) => waitAfterUnusedAnswers(count) / DAY_MS)
      expect(days).toEqual([1, 2, 4, 7, 7, 7])
    })
  })

  it('counts the tokens of an answer that could not be stored', async () => {
    const tenant = await seed()
    const provider = answering(() => READABLE)
    provider.complete.mockImplementationOnce(async () => {
      await prisma.testExecution.deleteMany({ where: tenant })
      return { text: READABLE, inputTokens: TOKENS, outputTokens: 0 }
    })

    await expect(run(tenant, { provider })).rejects.toThrow()

    expect(await analysed(tenant)).toBe(0)
    expect(await spentToday(tenant)).toBe(TOKENS)
  })

  describe('when the provider does not answer', () => {
    it('gives up on the run after two requests in a row', async () => {
      const tenant = await seed()
      const provider = down()

      await run(tenant, { provider, messages: WORDS.map((_, index) => messageOf(index)) })

      expect(provider.complete).toHaveBeenCalledTimes(2)
    })

    it('goes on when a request fails now and then', async () => {
      const tenant = await seed()
      let requests = 0
      const provider = answering(() => {
        requests += 1
        if (requests % 2 === 1) throw new Error('status 503')
        return READABLE
      })

      await run(tenant, { provider, messages: [0, 1, 2, 3, 4, 5].map(messageOf) })

      expect(provider.complete).toHaveBeenCalledTimes(6)
      expect(await analysed(tenant)).toBe(3)
    })

    it('asks about the same failure again at once, then after longer and longer waits', async () => {
      const tenant = await seed()
      const provider = down()
      const at = (now: Date) => run(tenant, { provider, now })

      await at(TODAY)
      await at(TODAY)
      expect(provider.complete).toHaveBeenCalledTimes(2)

      await at(after(5 * MINUTE_MS - 1))
      expect(provider.complete).toHaveBeenCalledTimes(2)
      await at(after(5 * MINUTE_MS))
      expect(provider.complete).toHaveBeenCalledTimes(3)
      await at(after(14 * MINUTE_MS))
      expect(provider.complete).toHaveBeenCalledTimes(3)

      expect([1, 2, 3, 4, 40].map((count) => waitAfterFailedRequests(count) / MINUTE_MS)).toEqual([
        0,
        5,
        10,
        20,
        24 * 60,
      ])
    })

    it('does not take a request that the end of the lease cut off for an outage', async () => {
      const tenant = await seed()
      const slow: LlmProvider = {
        name: 'slow',
        model: 'slow-model',
        complete: (request: LlmRequest) =>
          new Promise<LlmResult>((_resolve, reject) => {
            request.signal?.addEventListener('abort', () => reject(request.signal?.reason))
          }),
      }
      const pause = createProviderPause()
      for (const message of [messageOf(0), messageOf(1), messageOf(2)]) {
        const deadline = new Date(Date.now() + 200)
        await run(tenant, { provider: slow, messages: [message], pause, deadline })
      }

      expect(pause.isOn()).toBe(false)
    })

    it('asks a provider that is down twice, not twice for every run', async () => {
      const tenant = await seed()
      await prisma.projectPolicy.create({
        data: { ...tenant, aiRcaEnabled: true, aiDailyTokenBudget: 1_000_000 },
      })
      const queue = new IngestionQueue(prisma)
      for (let index = 0; index < 4; index += 1) {
        const batch: IngestRunBatch = {
          contractVersion: '0.1.0',
          idempotencyKey: randomUUID(),
          resource: {
            ciProvider: 'github_actions',
            commitSha: 'abc1234',
            branch: 'main',
            trigger: 'push',
          },
          run: { status: 'failed', startedAt: TODAY },
          executions: [0, 1, 2].map((test) => ({
            filePath: 'e2e/a.spec.ts',
            suite: 'a',
            title: messageOf(test),
            status: 'fail',
            attempt: 1,
            startedAt: TODAY,
            durationMs: 10,
            error: { type: 'Error', message: messageOf(test) },
          })),
        }
        await queue.enqueue({
          ...tenant,
          idempotencyKey: batch.idempotencyKey,
          payload: JSON.parse(JSON.stringify(batch)),
        })
      }
      const provider = down()

      expect(await createWorker(prisma, queue, { provider }).tick()).toBe(4)

      expect(provider.complete).toHaveBeenCalledTimes(2)
      expect(await prisma.ingestionJob.count({ where: { ...tenant, status: 'done' } })).toBe(4)
    })
  })

  describe('when several workers see it at once', () => {
    it('asks the model once', async () => {
      const tenant = await seed()
      await run(tenant, { provider: down() })
      const second = answering(READABLE)
      const first = answering(READABLE)
      first.complete.mockImplementationOnce(async () => {
        await run(tenant, { provider: second })
        return { text: READABLE, inputTokens: TOKENS, outputTokens: 0 }
      })

      await run(tenant, { provider: first })

      expect(first.complete).toHaveBeenCalledTimes(1)
      expect(second.complete).not.toHaveBeenCalled()
      expect(await analysed(tenant)).toBe(1)
    })

    it('leaves a failure to the worker that is asking about it', async () => {
      const tenant = await seed()
      const messages = [messageOf(0), messageOf(1)]
      await run(tenant, { provider: down(), messages: [messages[1]!] })
      let answer = (): void => undefined
      const asked = new Promise<void>((resolve) => {
        answer = resolve
      })
      const second = answering(READABLE)
      second.complete.mockImplementationOnce(async () => {
        await asked
        return { text: READABLE, inputTokens: TOKENS, outputTokens: 0 }
      })
      const first = answering(READABLE)
      let other: Promise<void> = Promise.resolve()
      first.complete.mockImplementationOnce(async () => {
        other = run(tenant, { provider: second, messages: [messages[1]!] })
        await vi.waitFor(() => expect(second.complete).toHaveBeenCalled(), { timeout: 5_000 })
        return { text: READABLE, inputTokens: TOKENS, outputTokens: 0 }
      })

      await run(tenant, { provider: first, messages })
      answer()
      await other

      expect(first.complete).toHaveBeenCalledTimes(1)
      expect(await analysed(tenant)).toBe(2)
    })

    it('does not ask about a failure another worker analysed in the meantime', async () => {
      const tenant = await seed()
      const messages = [messageOf(0), messageOf(1)]
      await run(tenant, { provider: down(), messages: [messages[0]!] })
      await run(tenant, { provider: down(), messages: [messages[1]!] })
      const second = answering(READABLE)
      const first = answering(READABLE)
      first.complete.mockImplementationOnce(async () => {
        await run(tenant, { provider: second, messages: [messages[1]!] })
        await prisma.errorSignature.updateMany({ where: tenant, data: { analysisAfter: null } })
        return { text: READABLE, inputTokens: TOKENS, outputTokens: 0 }
      })

      await run(tenant, { provider: first, messages })

      expect(second.complete).toHaveBeenCalledTimes(1)
      expect(first.complete).toHaveBeenCalledTimes(1)
      expect(await analysed(tenant)).toBe(2)
    })

    it('shares one budget between them', async () => {
      const tenant = await seed()
      const second = answering(READABLE)
      const first = answering(READABLE)
      first.complete.mockImplementationOnce(async () => {
        await run(tenant, { provider: second, messages: [messageOf(5)], budget: 2 * TOKENS })
        return { text: READABLE, inputTokens: TOKENS, outputTokens: 0 }
      })

      await run(tenant, {
        provider: first,
        messages: [messageOf(0), messageOf(1), messageOf(2)],
        budget: 2 * TOKENS,
      })

      expect(await spentToday(tenant)).toBe(2 * TOKENS)
    })
  })
})

describe('a pause for a provider that does not answer', () => {
  const pauseAt = () => {
    let now = 0
    const pause = createProviderPause(() => now)
    return {
      pause,
      pass: (ms: number) => {
        now += ms
      },
    }
  }

  it('starts with the second failed request in a row and ends after a minute', () => {
    const { pause, pass } = pauseAt()
    pause.failed()
    expect(pause.isOn()).toBe(false)
    pause.failed()
    expect(pause.isOn()).toBe(true)
    pass(MINUTE_MS - 1)
    expect(pause.isOn()).toBe(true)
    pass(1)
    expect(pause.isOn()).toBe(false)
  })

  it('doubles while the provider stays down, up to an hour, so a day costs few requests', () => {
    const { pause, pass } = pauseAt()
    let requests = 0
    for (let minute = 0; minute < 24 * 60; minute += 1) {
      if (!pause.isOn()) {
        requests += 1
        pause.failed()
      }
      pass(MINUTE_MS)
    }
    expect(requests).toBe(30)
  })

  it('forgets the failures once there is an answer', () => {
    const { pause } = pauseAt()
    pause.failed()
    pause.answered()
    pause.failed()
    expect(pause.isOn()).toBe(false)
  })
})
