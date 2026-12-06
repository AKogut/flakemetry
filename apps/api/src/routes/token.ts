import type { FastifyInstance } from 'fastify'

import { authenticateProject, effectiveScopes } from '../auth'
import type { RouteDeps } from './deps'

export const registerTokenRoute = (app: FastifyInstance, deps: RouteDeps): void => {
  const { prisma, rateLimited } = deps

  app.get('/v1/token', async (request, reply) => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }

    if (rateLimited(project.projectId, reply)) {
      return reply.code(429).send({ error: 'rate_limited' })
    }

    return reply.code(200).send({ scopes: effectiveScopes(project) })
  })
}
