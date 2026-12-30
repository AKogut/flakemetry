import { runGateInputSchema, runSummaryInputSchema } from '@flakemetry/contracts'
import {
  getPrGate,
  getProgressWithoutRun,
  getRunSummaryByCommit,
  renderGateComment,
  renderPrComment,
} from '@flakemetry/queries'
import type { FastifyInstance, FastifyRequest } from 'fastify'

import { authenticateProject, hasScope } from '../auth'
import type { RouteDeps } from './deps'

const commitShaOf = (request: FastifyRequest): string | undefined =>
  runSummaryInputSchema.safeParse(request.query).data?.commitSha

export const registerRunRoutes = (app: FastifyInstance, deps: RouteDeps): void => {
  const { prisma, rateLimited } = deps

  app.get('/v1/runs/summary', async (request, reply) => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }
    // A summary is a read. Accepting either scope keeps the PR-comment action working with
    // the ingest token it already has, while a read-only token can fetch it too.
    if (!hasScope(project, 'ingest') && !hasScope(project, 'read')) {
      return reply.code(403).send({ error: 'insufficient_scope' })
    }

    if (rateLimited(project.projectId, reply)) {
      return reply.code(429).send({ error: 'rate_limited' })
    }

    const commitSha = commitShaOf(request)
    if (!commitSha) return reply.code(400).send({ error: 'invalid_commit_sha' })

    const summary = await getRunSummaryByCommit(prisma, project.projectId, commitSha)
    if (!summary) {
      const progress = await getProgressWithoutRun(prisma, project.projectId, commitSha)
      return reply.code(200).send({ found: false, progress })
    }

    return reply.code(200).send({ found: true, summary, markdown: renderPrComment(summary) })
  })

  app.get('/v1/runs/gate', async (request, reply) => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }
    if (!hasScope(project, 'ingest') && !hasScope(project, 'read')) {
      return reply.code(403).send({ error: 'insufficient_scope' })
    }

    if (rateLimited(project.projectId, reply)) {
      return reply.code(429).send({ error: 'rate_limited' })
    }

    const query = request.query as { baseBranch?: string; strictness?: string }
    const commitSha = commitShaOf(request)
    if (!commitSha) return reply.code(400).send({ error: 'invalid_commit_sha' })
    const baseBranch = runGateInputSchema.shape.baseBranch.safeParse(query.baseBranch)
    if (!baseBranch.success) {
      return reply.code(400).send({ error: 'invalid_base_branch' })
    }
    const strictness = runGateInputSchema.shape.strictness.safeParse(query.strictness || undefined)
    if (!strictness.success) {
      return reply
        .code(400)
        .send({ error: 'invalid_strictness', message: 'strictness must be off, new or any' })
    }

    const gate = await getPrGate(prisma, project.projectId, commitSha, {
      baseBranch: baseBranch.data,
      strictness: strictness.data,
    })
    if (!gate) {
      const progress = await getProgressWithoutRun(prisma, project.projectId, commitSha)
      return reply.code(200).send({ found: false, progress })
    }

    return reply.code(200).send({ found: true, gate, markdown: renderGateComment(gate) })
  })
}
