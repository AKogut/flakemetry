import {
  artifactPresignRequestSchema,
  distinctArtifactNames,
  isAllowedArtifactContentType,
} from '@flakemetry/contracts'
import { scrubSecrets } from '@flakemetry/db'
import { artifactKey } from '@flakemetry/storage'
import type { FastifyInstance } from 'fastify'

import { authenticateProject, hasScope } from '../auth'
import type { RouteDeps } from './deps'

export const registerArtifactRoutes = (app: FastifyInstance, deps: RouteDeps): void => {
  const { prisma, rateLimited } = deps

  app.post('/v1/artifacts/presign', async (request, reply) => {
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

    const store = deps.store
    if (!store) {
      return reply.code(501).send({ error: 'artifacts_disabled' })
    }

    const parsed = artifactPresignRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'invalid_payload',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }

    const rejected = parsed.data.artifacts.find(
      (artifact) => !isAllowedArtifactContentType(artifact.contentType),
    )
    if (rejected) {
      return reply
        .code(415)
        .send({ error: 'unsupported_content_type', contentType: rejected.contentType })
    }

    const objectNames = distinctArtifactNames(
      parsed.data.artifacts.map((artifact) => ({ ...artifact, name: scrubSecrets(artifact.name) })),
    )
    const items = await Promise.all(
      parsed.data.artifacts.map(async (artifact, index) => {
        const key = artifactKey({
          orgId: project.orgId,
          projectId: project.projectId,
          idempotencyKey: parsed.data.idempotencyKey,
          executionIndex: artifact.executionIndex,
          name: objectNames[index]!,
        })
        return {
          executionIndex: artifact.executionIndex,
          name: artifact.name,
          key,
          uploadUrl: await store.presignUpload(key, artifact.contentType, {
            contentLength: artifact.sizeBytes,
          }),
        }
      }),
    )

    return reply.code(200).send({ items })
  })
}
