import { codeownersUploadSchema } from '@flakemetry/contracts'
import type { FastifyInstance } from 'fastify'

import { authenticateProject, hasScope } from '../auth'
import type { RouteDeps } from './deps'

export const registerCodeownersRoute = (app: FastifyInstance, deps: RouteDeps): void => {
  const { prisma, rateLimited } = deps

  app.put('/v1/codeowners', async (request, reply) => {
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

    const parsed = codeownersUploadSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'invalid_payload',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }

    const content = parsed.data.content.trim()
    await prisma.project.update({
      where: { id: project.projectId },
      data: { codeowners: content.length > 0 ? content : null },
    })

    return reply.code(200).send({ ok: true })
  })
}
