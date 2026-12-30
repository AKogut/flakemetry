import { type NotificationChannelConfig, notificationRoutingSchema } from '@flakemetry/contracts'
import type { PrismaClient } from '@flakemetry/db'
import { overLimit, reachesEveryRecipient } from '@flakemetry/notify'
import type { FastifyInstance } from 'fastify'

import { authenticateProject, hasScope } from '../auth'
import type { RouteDeps } from './deps'

const refusalOf = ({ kind, target }: NotificationChannelConfig): string | null => {
  const tooMuch = overLimit(kind, target)
  if (tooMuch) return tooMuch
  return kind !== 'email' || reachesEveryRecipient(target)
    ? null
    : 'an email channel needs an address such as qa@acme.com, or several with commas between them'
}

const badTargets = (channels: readonly NotificationChannelConfig[]) =>
  channels.flatMap((channel, index) => {
    const message = refusalOf(channel)
    return message ? [{ path: `channels.${index}.target`, message }] : []
  })

const syncConfigChannels = (
  prisma: PrismaClient,
  tenant: { orgId: string; projectId: string },
  declared: readonly NotificationChannelConfig[],
): Promise<void> =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`config-channels:${tenant.projectId}`}, 0))
    `
    const stored = await tx.notificationChannel.findMany({
      where: { projectId: tenant.projectId, source: 'config' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, kind: true, target: true, events: true },
    })

    const added: NotificationChannelConfig[] = []
    for (const channel of declared) {
      const sameAddress = stored.filter(
        ({ kind, target }) => kind === channel.kind && target === channel.target,
      )
      const unchanged = sameAddress.find(({ events }) => events.join() === channel.events.join())
      const kept = unchanged ?? sameAddress[0]
      if (!kept) {
        added.push(channel)
        continue
      }
      stored.splice(stored.indexOf(kept), 1)
      if (!unchanged) {
        await tx.notificationChannel.update({
          where: { id: kept.id },
          data: { events: channel.events },
          select: { id: true },
        })
      }
    }

    await tx.notificationChannel.deleteMany({ where: { id: { in: stored.map(({ id }) => id) } } })
    await tx.notificationChannel.createMany({
      data: added.map(({ kind, target, events }) => ({
        ...tenant,
        kind,
        target,
        events,
        source: 'config',
      })),
    })
  })

export const registerNotificationRoute = (app: FastifyInstance, deps: RouteDeps): void => {
  const { prisma, rateLimited } = deps

  app.put('/v1/notifications/routing', async (request, reply) => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }
    if (!hasScope(project, 'ingest')) {
      return reply
        .code(403)
        .send({ error: 'insufficient_scope', message: 'this endpoint needs the "ingest" scope' })
    }

    if (rateLimited(project.projectId, reply)) {
      return reply.code(429).send({ error: 'rate_limited' })
    }

    const parsed = notificationRoutingSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'invalid_payload',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }

    const issues = badTargets(parsed.data.channels)
    if (issues.length > 0) return reply.code(400).send({ error: 'invalid_payload', issues })

    await syncConfigChannels(
      prisma,
      { orgId: project.orgId, projectId: project.projectId },
      parsed.data.channels,
    )

    return reply.code(200).send({ ok: true, channels: parsed.data.channels.length })
  })
}
