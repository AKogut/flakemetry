import { notificationRoutingSchema } from '@flakemetry/contracts'
import type { FastifyInstance } from 'fastify'

import { authenticateProject, hasScope } from '../auth'
import type { RouteDeps } from './deps'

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
      return reply.code(400).send({ error: 'invalid_payload' })
    }

    await prisma.$transaction([
      prisma.notificationChannel.deleteMany({
        where: { projectId: project.projectId, source: 'config' },
      }),
      prisma.notificationChannel.createMany({
        data: parsed.data.channels.map((channel) => ({
          orgId: project.orgId,
          projectId: project.projectId,
          kind: channel.kind,
          target: channel.target,
          events: channel.events,
          source: 'config',
        })),
      }),
    ])

    return reply.code(200).send({ ok: true, channels: parsed.data.channels.length })
  })
}
