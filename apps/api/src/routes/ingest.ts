import {
  ingestRunBatchSchema,
  junitIngestSchema,
  junitToIngestBatch,
  otlpToIngestBatch,
  otlpTraceRequestSchema,
  parsedReportSchema,
  parseJunitXml,
  pluginIngestRequestSchema,
} from '@flakemetry/contracts'
import { DEFAULT_PLUGIN_TIMEOUT_MS, withDeadline } from '@flakemetry/plugin-host'
import type { FastifyInstance } from 'fastify'

import { authenticateProject, hasScope } from '../auth'
import { apiMetrics } from '../telemetry'
import type { RouteDeps } from './deps'

export const registerIngestRoutes = (app: FastifyInstance, deps: RouteDeps): void => {
  const { prisma, queue, admit, setRetryAfter } = deps

  app.post('/v1/ingest', async (request, reply) => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }
    if (!hasScope(project, 'ingest')) {
      return reply
        .code(403)
        .send({ error: 'insufficient_scope', message: 'this endpoint needs the "ingest" scope' })
    }

    const admission = await admit(project.projectId)
    if (!admission.ok) {
      setRetryAfter(reply, admission.retryAfterMs)
      return reply.code(admission.status).send({ error: admission.reason })
    }

    const parsed = ingestRunBatchSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'invalid_payload',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }

    const batch = parsed.data
    const { jobId, deduplicated } = await queue.enqueue({
      orgId: project.orgId,
      projectId: project.projectId,
      idempotencyKey: batch.idempotencyKey,
      payload: JSON.parse(JSON.stringify(batch)),
    })

    apiMetrics.runsAccepted.add(1)
    apiMetrics.executionsAccepted.add(batch.executions.length)

    return reply.code(202).send({
      receiptId: jobId,
      acceptedExecutions: batch.executions.length,
      deduplicated,
    })
  })

  app.post('/v1/ingest/junit', async (request, reply) => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }
    if (!hasScope(project, 'ingest')) {
      return reply
        .code(403)
        .send({ error: 'insufficient_scope', message: 'this endpoint needs the "ingest" scope' })
    }

    const admission = await admit(project.projectId)
    if (!admission.ok) {
      setRetryAfter(reply, admission.retryAfterMs)
      return reply.code(admission.status).send({ error: admission.reason })
    }

    const parsed = junitIngestSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'invalid_payload',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }

    let junit
    try {
      junit = parseJunitXml(parsed.data.xml)
    } catch (error) {
      return reply.code(400).send({
        error: 'invalid_junit_xml',
        message: error instanceof Error ? error.message : 'could not parse the report',
      })
    }

    if (junit.executions.length === 0) {
      return reply.code(400).send({
        error: 'empty_report',
        message: 'the report contains no test cases',
      })
    }

    const batch = junitToIngestBatch(junit, {
      idempotencyKey: parsed.data.idempotencyKey,
      resource: parsed.data.resource,
      variant: parsed.data.variant,
    })

    const { jobId, deduplicated } = await queue.enqueue({
      orgId: project.orgId,
      projectId: project.projectId,
      idempotencyKey: batch.idempotencyKey,
      payload: JSON.parse(JSON.stringify(batch)),
    })

    apiMetrics.runsAccepted.add(1)
    apiMetrics.executionsAccepted.add(batch.executions.length)

    return reply.code(202).send({
      receiptId: jobId,
      acceptedExecutions: batch.executions.length,
      deduplicated,
    })
  })

  const parsers = new Map(
    (deps.plugins ?? [])
      .filter((plugin) => plugin.parse)
      .map((plugin) => [plugin.name, plugin] as const),
  )

  app.post('/v1/ingest/plugin/:name', async (request, reply) => {
    const { name } = request.params as { name: string }
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }
    if (!hasScope(project, 'ingest')) {
      return reply
        .code(403)
        .send({ error: 'insufficient_scope', message: 'this endpoint needs the "ingest" scope' })
    }

    const plugin = parsers.get(name)
    if (!plugin?.parse) {
      return reply.code(404).send({
        error: 'unknown_plugin',
        message: `no ingestion plugin named "${name}" is loaded`,
        available: [...parsers.keys()],
      })
    }

    const admission = await admit(project.projectId)
    if (!admission.ok) {
      setRetryAfter(reply, admission.retryAfterMs)
      return reply.code(admission.status).send({ error: admission.reason })
    }

    const parsed = pluginIngestRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'invalid_payload',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }

    const parse = plugin.parse
    let output: unknown
    try {
      output = await withDeadline(
        () => parse(parsed.data.content),
        deps.pluginTimeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS,
        `plugin ${plugin.name}`,
      )
    } catch (error) {
      return reply.code(422).send({
        error: 'plugin_failed',
        message: error instanceof Error ? error.message : String(error),
      })
    }

    const report = parsedReportSchema.safeParse(output)
    if (!report.success) {
      return reply.code(422).send({
        error: 'invalid_plugin_output',
        issues: report.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }
    if (report.data.executions.length === 0) {
      return reply.code(400).send({
        error: 'empty_report',
        message: 'the plugin found no test cases in the content',
      })
    }

    const candidate = ingestRunBatchSchema.safeParse(
      junitToIngestBatch(report.data, {
        idempotencyKey: parsed.data.idempotencyKey,
        resource: parsed.data.resource,
      }),
    )
    if (!candidate.success) {
      return reply.code(422).send({
        error: 'invalid_plugin_output',
        issues: candidate.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }
    const batch = candidate.data

    const { jobId, deduplicated } = await queue.enqueue({
      orgId: project.orgId,
      projectId: project.projectId,
      idempotencyKey: batch.idempotencyKey,
      payload: JSON.parse(JSON.stringify(batch)),
    })

    apiMetrics.runsAccepted.add(1)
    apiMetrics.executionsAccepted.add(batch.executions.length)

    return reply.code(202).send({
      receiptId: jobId,
      acceptedExecutions: batch.executions.length,
      deduplicated,
    })
  })

  app.post('/v1/traces', async (request, reply) => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
    }
    if (!hasScope(project, 'ingest')) {
      return reply
        .code(403)
        .send({ error: 'insufficient_scope', message: 'this endpoint needs the "ingest" scope' })
    }

    const admission = await admit(project.projectId)
    if (!admission.ok) {
      setRetryAfter(reply, admission.retryAfterMs)
      return reply
        .code(admission.status)
        .send({ partialSuccess: { rejectedSpans: '0', errorMessage: admission.reason } })
    }

    const parsedRequest = otlpTraceRequestSchema.safeParse(request.body)
    if (!parsedRequest.success) {
      return reply.code(400).send({
        partialSuccess: { rejectedSpans: '0', errorMessage: 'malformed OTLP payload' },
      })
    }

    let batch
    try {
      batch = ingestRunBatchSchema.parse(otlpToIngestBatch(parsedRequest.data))
    } catch (error) {
      return reply.code(400).send({
        partialSuccess: {
          rejectedSpans: '0',
          errorMessage: error instanceof Error ? error.message : 'unmappable OTLP payload',
        },
      })
    }

    await queue.enqueue({
      orgId: project.orgId,
      projectId: project.projectId,
      idempotencyKey: batch.idempotencyKey,
      payload: JSON.parse(JSON.stringify(batch)),
    })

    apiMetrics.runsAccepted.add(1)
    apiMetrics.executionsAccepted.add(batch.executions.length)

    return reply.code(200).send({})
  })
}
