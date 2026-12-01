import {
  ingestRunBatchSchema,
  junitIngestSchema,
  junitToIngestBatch,
  OTLP_CONTENT_TYPES,
  otlpTraceRequestSchema,
  parsedReportSchema,
  parseJunitXml,
  pluginIngestRequestSchema,
} from '@flakemetry/contracts'
import { DEFAULT_PLUGIN_TIMEOUT_MS, withDeadline } from '@flakemetry/plugin-host'
import { errorCodes, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'

import { authenticateProject, hasScope } from '../auth'
import { decodeOtlpProtobuf, protobufReplyBody } from '../otlp-protobuf'
import { emptyRefusals, planTraces, refusalMessage, refusedSpans } from '../otlp-traces'
import { apiMetrics } from '../telemetry'
import type { RouteDeps } from './deps'

const TRACES_ROUTE = '/v1/traces'
const TRACES_CONTENT_TYPES: readonly string[] = Object.values(OTLP_CONTENT_TYPES)

const mediaTypeOf = (request: FastifyRequest): string =>
  (request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()

const isProtobuf = (request: FastifyRequest): boolean =>
  mediaTypeOf(request) === OTLP_CONTENT_TYPES.protobuf

const registerOtlpProtobufParser = (app: FastifyInstance): void => {
  app.addContentTypeParser(
    OTLP_CONTENT_TYPES.protobuf,
    { parseAs: 'buffer' },
    (request, body, done) => {
      if (request.routeOptions.url !== TRACES_ROUTE) {
        done(new errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE())
        return
      }
      try {
        done(null, decodeOtlpProtobuf(body as Buffer))
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        done(
          Object.assign(new Error(`malformed OTLP protobuf payload: ${reason}`), {
            statusCode: 400,
          }),
        )
      }
    },
  )
}

export const registerIngestRoutes = (app: FastifyInstance, deps: RouteDeps): void => {
  const { prisma, queue, staging, maxSpansPerTrace, admit, admitStaging, setRetryAfter } = deps

  registerOtlpProtobufParser(app)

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

  const tracesRouteOptions = {
    onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
      if (TRACES_CONTENT_TYPES.includes(mediaTypeOf(request))) return
      reply.header('accept-post', TRACES_CONTENT_TYPES.join(', '))
      return reply.code(415).send({
        error: 'unsupported_media_type',
        message: `send OTLP as ${TRACES_CONTENT_TYPES.join(' or ')}, not ${request.headers['content-type'] ?? 'a body without a content type'}`,
      })
    },
    onSend: async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      if (!isProtobuf(request)) return payload
      reply.header('content-type', OTLP_CONTENT_TYPES.protobuf)
      return Buffer.from(protobufReplyBody(reply.statusCode, payload))
    },
  }

  app.post('/v1/traces', tracesRouteOptions, async (request, reply) => {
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

    const carriesSpans = parsedRequest.data.resourceSpans.some((resourceSpans) =>
      resourceSpans.scopeSpans.some((scopeSpans) => scopeSpans.spans.length > 0),
    )
    if (!carriesSpans) return reply.code(200).send({})

    const plan = planTraces(parsedRequest.data)
    if (!plan.ok) {
      return reply.code(400).send({
        partialSuccess: { rejectedSpans: '0', errorMessage: plan.problem },
      })
    }

    if (plan.traces.some((trace) => !trace.input.whole)) {
      const staged = await admitStaging()
      if (!staged.ok) {
        setRetryAfter(reply, staged.retryAfterMs)
        return reply
          .code(staged.status)
          .send({ partialSuccess: { rejectedSpans: '0', errorMessage: staged.reason } })
      }
    }

    const refusals = emptyRefusals(plan.unaddressed)
    for (const trace of plan.traces) {
      const outcome = await staging.receive({
        orgId: project.orgId,
        projectId: project.projectId,
        ...trace.input,
      })
      if (outcome.kind === 'enqueued') {
        apiMetrics.runsAccepted.add(1)
        apiMetrics.executionsAccepted.add(trace.executions)
      } else if (outcome.kind === 'staged') {
        apiMetrics.spansStaged.add(outcome.staged)
        refusals.excess += outcome.excess
      } else {
        refusals.late[outcome.state] += outcome.late
      }
    }

    const refused = refusedSpans(refusals)
    if (refused === 0) return reply.code(200).send({})
    apiMetrics.spansRefused.add(refused)
    return reply.code(200).send({
      partialSuccess: {
        rejectedSpans: String(refused),
        errorMessage: refusalMessage(refusals, maxSpansPerTrace),
      },
    })
  })
}
