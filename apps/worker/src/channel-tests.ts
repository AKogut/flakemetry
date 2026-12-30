import { setTimeout } from 'node:timers/promises'

import type { PrismaClient } from '@flakemetry/db'
import {
  asCode,
  CHANNEL_TEST,
  createDispatcher,
  type Dispatcher,
  type NotificationEvent,
  timeoutReason,
} from '@flakemetry/notify'
import {
  claimChannelTests,
  type ClaimedChannelTest,
  recordChannelAttempt,
} from '@flakemetry/queries'

import { isChannelKind, toChannel } from './channels'
import { dashboardFrom, emailSenderFrom, logNotifyError } from './notify'

const LOOK_EVERY_MS = 2_000
const ANSWER_WITHIN_MS = 20_000

export interface ChannelTestOptions {
  sendTo: Dispatcher['sendTo']
  dashboardUrl: string | null
  answerWithinMs?: number
}

export interface ChannelTests {
  look: () => Promise<number>
  settled: () => Promise<void>
}

const messageOf = (test: ClaimedChannelTest, dashboardUrl: string | null): NotificationEvent => ({
  type: CHANNEL_TEST,
  projectId: test.projectId,
  projectName: test.projectName,
  heading: 'Test message',
  summary: `This is only a test of a notification channel of ${asCode(test.projectName)}. Somebody pressed Send test on the page Notifications. Nothing happened to your tests.`,
  url: dashboardUrl ? `${dashboardUrl}/projects/${test.projectId}/settings/notifications` : null,
  dedupeKey: `${CHANNEL_TEST}:${test.requestedAt.toISOString()}`,
})

export const createChannelTests = (
  prisma: PrismaClient,
  { sendTo, dashboardUrl, answerWithinMs = ANSWER_WITHIN_MS }: ChannelTestOptions,
): ChannelTests => {
  const running = new Set<Promise<void>>()

  const send = async (test: ClaimedChannelTest): Promise<void> => {
    const record = (failure: string | null) =>
      recordChannelAttempt(prisma, {
        channelId: test.id,
        failure,
        testRequestedAt: test.requestedAt,
      })
    if (!isChannelKind(test.kind)) {
      return record('this worker does not know this kind of channel')
    }
    const sending = sendTo(toChannel({ ...test, events: [] }), messageOf(test, dashboardUrl))
    const inTime = await Promise.race([sending, setTimeout(answerWithinMs, null, { ref: false })])
    await record(inTime ? inTime.failure : timeoutReason(answerWithinMs))
    if (!inTime) await record((await sending).failure)
  }

  return {
    async look() {
      const tests = await claimChannelTests(prisma)
      for (const test of tests) {
        const sent: Promise<void> = send(test)
          .catch(logNotifyError)
          .finally(() => running.delete(sent))
        running.add(sent)
      }
      return tests.length
    },
    async settled() {
      await Promise.all(running)
    },
  }
}

export const startChannelTests = (
  prisma: PrismaClient,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): (() => Promise<void>) => {
  const { sendTo } = createDispatcher({
    channels: [],
    fetchImpl,
    sendEmail: emailSenderFrom(env),
    onError: logNotifyError,
  })
  const tests = createChannelTests(prisma, { sendTo, dashboardUrl: dashboardFrom(env) })

  let looking = false
  const look = async (): Promise<void> => {
    if (looking) return
    looking = true
    try {
      await tests.look()
    } catch (error) {
      process.stderr.write(`worker: looking for channel tests failed ${String(error)}\n`)
    } finally {
      looking = false
    }
  }

  void look()
  const timer = setInterval(() => void look(), LOOK_EVERY_MS)
  return () => {
    clearInterval(timer)
    return tests.settled()
  }
}
