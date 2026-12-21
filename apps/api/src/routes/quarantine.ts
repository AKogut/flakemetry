import { idSchema, quarantineSetSchema } from '@flakemetry/contracts'
import { setQuarantine, TEST_NOT_FOUND } from '@flakemetry/queries'
import type { FastifyInstance } from 'fastify'

import { authenticateProject, hasScope } from '../auth'
import { explain } from '../issues'
import type { RouteDeps } from './deps'

export const registerQuarantineRoute = (app: FastifyInstance, deps: RouteDeps): void => {
  const { prisma, rateLimited } = deps

  /**
   * Its own scope, not `read` and not `ingest`. Quarantining a test stops it failing the
   * build, so this is the one call that can hide a real regression — a credential that
   * merely reads a dashboard, or one pasted into every CI job in the company, must not
   * also be able to make that decision.
   */
  app.post('/v1/tests/:testIdentityId/quarantine', async (request, reply) => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }
    if (!hasScope(project, 'quarantine')) {
      return reply.code(403).send({
        error: 'insufficient_scope',
        message: 'this endpoint needs a token with the "quarantine" scope',
      })
    }

    if (rateLimited(project.projectId, reply)) {
      return reply.code(429).send({ error: 'rate_limited' })
    }

    const parsed = quarantineSetSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_payload', message: explain(parsed.error) })
    }

    const testIdentityId = idSchema.safeParse(
      (request.params as { testIdentityId: string }).testIdentityId,
    )
    if (!testIdentityId.success) {
      return reply.code(404).send({ error: 'not_found', message: TEST_NOT_FOUND })
    }

    const outcome = await setQuarantine(prisma, {
      orgId: project.orgId,
      projectId: project.projectId,
      testIdentityId: testIdentityId.data,
      decision: parsed.data.decision,
      reason: parsed.data.reason ?? null,
    })

    if (outcome.status === 'rejected') {
      return reply.code(404).send({ error: 'not_found', message: outcome.reason })
    }

    return reply.code(200).send({
      quarantined: outcome.quarantined,
      override: outcome.override,
      changed: outcome.changed,
    })
  })
}
