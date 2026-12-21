import { Prisma, type PrismaClient } from '@flakemetry/db'

export const CHANNEL_TEST_PAUSE_SECONDS = 10

const PICKED_UP_WITHIN_SECONDS = 15
const ANSWERED_WITHIN_SECONDS = 45

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`

const before = (seconds: number): Prisma.Sql =>
  Prisma.sql`${NOW} - ${`${seconds} seconds`}::interval`

export const requestChannelTest = async (
  prisma: PrismaClient,
  { projectId, channelId }: { projectId: string; channelId: string },
): Promise<boolean> => {
  const accepted = await prisma.$executeRaw`
    UPDATE notification_channel
    SET test_state = 'pending', test_requested_at = ${NOW}
    WHERE id = ${channelId}::uuid AND project_id = ${projectId}::uuid
      AND (test_requested_at IS NULL
        OR test_requested_at <= ${before(CHANNEL_TEST_PAUSE_SECONDS)})
  `
  return accepted > 0
}

export interface ClaimedChannelTest {
  id: string
  projectId: string
  projectName: string
  kind: string
  target: string
  secret: string | null
  requestedAt: Date
}

export const claimChannelTests = (prisma: Prisma.TransactionClient, limit = 20) =>
  prisma.$queryRaw<ClaimedChannelTest[]>`
    UPDATE notification_channel AS channel
    SET test_state = 'sending'
    FROM (
      SELECT asked.id, project.name FROM notification_channel AS asked
      JOIN project ON project.id = asked.project_id
      WHERE asked.test_state = 'pending'
        AND asked.test_requested_at > ${before(PICKED_UP_WITHIN_SECONDS)}
      ORDER BY asked.test_requested_at
      LIMIT ${limit}
      FOR UPDATE OF asked SKIP LOCKED
    ) AS waiting
    WHERE channel.id = waiting.id
    RETURNING channel.id, channel.project_id AS "projectId", waiting.name AS "projectName",
      channel.kind, channel.target, channel.secret, channel.test_requested_at AS "requestedAt"
  `

export interface ChannelAttempt {
  channelId: string
  failure: string | null
  testRequestedAt?: Date
}

export const recordChannelAttempt = async (
  prisma: PrismaClient,
  { channelId, failure, testRequestedAt }: ChannelAttempt,
): Promise<void> => {
  await prisma.$executeRaw`
    UPDATE notification_channel
    SET last_attempt_at = ${NOW},
        last_failure = ${failure},
        last_delivered_at = CASE WHEN ${failure === null} THEN ${NOW} ELSE last_delivered_at END,
        test_state = CASE WHEN test_requested_at = ${testRequestedAt ?? null}::timestamp
          THEN NULL ELSE test_state END
    WHERE id = ${channelId}::uuid
  `
}

export type ChannelTestProgress = 'waiting' | 'not picked up' | 'no result'

export interface ChannelWithState {
  id: string
  kind: string
  target: string
  secret: string | null
  events: string[]
  source: string
  lastDeliveredAt: Date | null
  lastAttemptAt: Date | null
  lastFailure: string | null
  testRequestedAt: Date | null
  test: ChannelTestProgress | null
}

export const listChannels = (prisma: PrismaClient, projectId: string) =>
  prisma.$queryRaw<ChannelWithState[]>`
    SELECT id, kind, target, secret, COALESCE(events, '{}') AS events, source,
      last_delivered_at AS "lastDeliveredAt", last_attempt_at AS "lastAttemptAt",
      last_failure AS "lastFailure", test_requested_at AS "testRequestedAt",
      CASE
        WHEN test_state = 'pending' AND test_requested_at > ${before(PICKED_UP_WITHIN_SECONDS)}
          OR test_state = 'sending' AND test_requested_at > ${before(ANSWERED_WITHIN_SECONDS)}
          THEN 'waiting'
        WHEN last_attempt_at > test_requested_at THEN NULL
        WHEN test_state = 'pending' THEN 'not picked up'
        WHEN test_state = 'sending' THEN 'no result'
      END AS test
    FROM notification_channel
    WHERE project_id = ${projectId}::uuid
    ORDER BY created_at, id
  `
