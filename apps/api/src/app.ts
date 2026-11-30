import { Transform } from 'node:stream'
import { createGunzip } from 'node:zlib'

import rateLimit from '@fastify/rate-limit'
import {
  artifactPresignRequestSchema,
  codeownersUploadSchema,
  type FlakemetryPlugin,
  ingestRunBatchSchema,
  isAllowedArtifactContentType,
  junitIngestSchema,
  junitToIngestBatch,
  notificationRoutingSchema,
  otlpToIngestBatch,
  otlpTraceRequestSchema,
  parsedReportSchema,
  parseJunitXml,
  pluginIngestRequestSchema,
  quarantineSetSchema,
} from '@flakemetry/contracts'
import { IngestionQueue, type PrismaClient } from '@flakemetry/db'
import { DEFAULT_PLUGIN_TIMEOUT_MS, withDeadline } from '@flakemetry/plugin-host'
import {
  type BadgeVariant,
  type GateStrictness,
  getBadgeMetrics,
  getPrGate,
  getRunSummaryByCommit,
  isBadgeVariant,
  renderBadgeSvg,
  renderGateComment,
  renderPrComment,
  setQuarantine,
  toBadge,
  toShieldsJson,
} from '@flakemetry/queries'
import { artifactKey, type ObjectStore } from '@flakemetry/storage'
import { fastifyTRPCPlugin } from '@trpc/server/adapters/fastify'
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify'

import { authenticateProject, hasScope } from './auth'
import { createRateLimiter } from './rate-limit'
import { registerReadApi } from './rest'
import { apiMetrics } from './telemetry'
import { createContextFactory } from './trpc/context'
import { appRouter } from './trpc/router'
import type { TrustProxy } from './trust-proxy'

export interface AppOptions {
  prisma: PrismaClient
  queue?: IngestionQueue
  store?: ObjectStore | null
  bodyLimitBytes?: number
  maxDecompressedBytes?: number
  logger?: FastifyServerOptions['logger']
  maxQueueDepth?: number
  depthCacheMs?: number
  rateLimit?: { max: number; windowMs: number }
  rateLimitNow?: () => number
  failedAuthLimit?: { max: number; windowMs: number }
  addressLimit?: { max: number; windowMs: number }
  trustProxy?: TrustProxy
  now?: () => number
  plugins?: readonly FlakemetryPlugin[]
  pluginTimeoutMs?: number
}

export const FAILED_AUTH_LIMIT = { max: 100, windowMs: 60_000 }
export const ADDRESS_LIMIT = { max: 10_000, windowMs: 60_000 }

const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  '/health',
  '/badge/:token/:variant',
  '/openapi.json',
])

type Admission = { ok: true } | { ok: false; status: number; reason: string; retryAfterMs: number }

type AddressCheck = ReturnType<FastifyInstance['createRateLimit']>

export const buildApp = (options: AppOptions): FastifyInstance => {
  const { prisma } = options
  const queue = options.queue ?? new IngestionQueue(prisma)
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: options.bodyLimitBytes ?? 8 * 1024 * 1024,
    trustProxy: options.trustProxy ?? false,
  })

  const failedAuthLimit = options.failedAuthLimit ?? FAILED_AUTH_LIMIT
  const addressLimit = options.addressLimit ?? ADDRESS_LIMIT

  void app.register(rateLimit, {
    global: false,
    max: addressLimit.max,
    timeWindow: addressLimit.windowMs,
  })

  let addressCeiling: AddressCheck
  let failedAuth: AddressCheck
  app.after(() => {
    addressCeiling = app.createRateLimit()
    failedAuth = app.createRateLimit({
      max: failedAuthLimit.max,
      timeWindow: failedAuthLimit.windowMs,
    })
  })

  const limiter = createRateLimiter({
    max: options.rateLimit?.max ?? 600,
    windowMs: options.rateLimit?.windowMs ?? 60_000,
    now: options.rateLimitNow,
  })

  const now = options.now ?? (() => Date.now())
  const depthCacheMs = options.depthCacheMs ?? 1_000
  let cachedDepth = 0
  let depthReadAt = -Infinity

  const queueDepth = async (): Promise<number> => {
    const at = now()
    if (at - depthReadAt < depthCacheMs) return cachedDepth
    cachedDepth = await queue.depth()
    depthReadAt = at
    return cachedDepth
  }

  const maxDecompressedBytes = options.maxDecompressedBytes ?? 16 * 1024 * 1024

  app.addHook('onRequest', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-frame-options', 'DENY')
    reply.header('referrer-policy', 'no-referrer')
    reply.header('cross-origin-resource-policy', 'same-origin')
    reply.header('cache-control', 'no-store')
    if (process.env.NODE_ENV === 'production') {
      reply.header('strict-transport-security', 'max-age=63072000; includeSubDomains')
    }
  })

  app.addHook('preParsing', async (request, _reply, payload) => {
    if (request.headers['content-encoding'] !== 'gzip') return payload
    delete request.headers['content-encoding']
    delete request.headers['content-length']
    const gunzip = createGunzip()
    let total = 0
    const cap = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        total += chunk.length
        if (total > maxDecompressedBytes) {
          callback(new Error('decompressed body exceeds limit'))
          return
        }
        callback(null, chunk)
      },
    })
    payload.on('error', (error) => gunzip.destroy(error))
    gunzip.on('error', (error) => cap.destroy(error))
    payload.pipe(gunzip).pipe(cap)
    return cap
  })

  app.addHook('onResponse', async (request, reply) => {
    apiMetrics.requestDuration.record(reply.elapsedTime, {
      route: request.routeOptions.url ?? request.url,
      status: reply.statusCode,
    })
  })

  const admit = async (projectId: string): Promise<Admission> => {
    const decision = limiter.check(projectId)
    if (!decision.allowed) {
      apiMetrics.rateLimited.add(1)
      return { ok: false, status: 429, reason: 'rate_limited', retryAfterMs: decision.retryAfterMs }
    }
    if (options.maxQueueDepth != null && (await queueDepth()) >= options.maxQueueDepth) {
      apiMetrics.backpressured.add(1)
      return { ok: false, status: 503, reason: 'backpressure', retryAfterMs: 1_000 }
    }
    return { ok: true }
  }

  const setRetryAfter = (reply: FastifyReply, ms: number): void => {
    reply.header('retry-after', Math.max(1, Math.ceil(ms / 1_000)))
  }

  const authenticated = (request: FastifyRequest): boolean => {
    const route = request.routeOptions.url
    return route !== undefined && !PUBLIC_ROUTES.has(route)
  }

  app.addHook('onRequest', async (request, reply) => {
    if (!authenticated(request)) return

    const failures = await failedAuth(request, { increment: false })
    if (!failures.isAllowed && failures.isExceeded) {
      apiMetrics.rateLimited.add(1, { limit: 'failed_auth' })
      setRetryAfter(reply, failures.ttl)
      return reply.code(429).send({
        error: 'rate_limited',
        message: 'too many failed authentications from this address',
      })
    }

    const requests = await addressCeiling(request)
    if (!requests.isAllowed && requests.isExceeded) {
      apiMetrics.rateLimited.add(1, { limit: 'address' })
      setRetryAfter(reply, requests.ttl)
      return reply
        .code(429)
        .send({ error: 'rate_limited', message: 'too many requests from this address' })
    }
  })

  app.addHook('onSend', async (request, reply, payload) => {
    const status = payload instanceof Response ? payload.status : reply.statusCode
    if (status === 401 && authenticated(request)) await failedAuth(request)
    return payload
  })

  app.get('/health', async () => ({ status: 'ok', service: 'api' }))

  const BADGE_CACHE_SECONDS = 300
  const unknownBadge = { label: 'flakemetry', message: 'unknown', color: '#8b949e' }

  /**
   * Public by design: GitHub's image proxy fetches this with no headers, so the badge token
   * in the path is the whole authorisation. It is read-only and grants nothing but the four
   * aggregate numbers below.
   *
   * It never returns 5xx. A broken badge in a README is a broken image for every reader of
   * that page, so an unknown project, a bad variant and a database that is having a bad
   * moment all render the same grey "unknown" pill instead.
   */
  const badgeHandler = async (
    request: { params: unknown; url: string },
    reply: FastifyReply,
    format: 'svg' | 'json',
  ): Promise<unknown> => {
    const { token, variant } = request.params as { token?: string; variant?: string }

    const send = (badge: { label: string; message: string; color: string }, status = 200) => {
      const body = format === 'svg' ? renderBadgeSvg(badge) : JSON.stringify(toShieldsJson(badge))
      reply.header('cache-control', `public, max-age=${BADGE_CACHE_SECONDS}`)
      reply.header(
        'etag',
        `W/"${Buffer.from(`${badge.label}:${badge.message}`).toString('base64url')}"`,
      )
      reply.header(
        'content-type',
        format === 'svg' ? 'image/svg+xml; charset=utf-8' : 'application/json; charset=utf-8',
      )
      return reply.code(status).send(body)
    }

    try {
      const name = (variant ?? 'health').replace(/\.(svg|json)$/, '')
      if (!token || !isBadgeVariant(name)) return send(unknownBadge)

      if (!limiter.check(`badge:${token}`).allowed) {
        apiMetrics.rateLimited.add(1)
        return send(unknownBadge, 429)
      }

      const project = await prisma.project.findUnique({
        where: { badgeToken: token },
        select: { id: true },
      })
      if (!project) return send(unknownBadge)

      const metrics = await getBadgeMetrics(prisma, project.id)
      return send(toBadge(name as BadgeVariant, metrics))
    } catch {
      return send(unknownBadge)
    }
  }

  app.get('/badge/:token/:variant', async (request, reply) =>
    badgeHandler(request, reply, request.url.endsWith('.json') ? 'json' : 'svg'),
  )

  registerReadApi(app, { prisma, limiter, store: options.store ?? null })

  void app.register(fastifyTRPCPlugin, {
    prefix: '/trpc',
    trpcOptions: { router: appRouter, createContext: createContextFactory(prisma, limiter) },
  })

  const rateLimited = (projectId: string, reply: FastifyReply): boolean => {
    const decision = limiter.check(projectId)
    if (decision.allowed) return false
    apiMetrics.rateLimited.add(1)
    setRetryAfter(reply, decision.retryAfterMs)
    return true
  }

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
    (options.plugins ?? [])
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
        options.pluginTimeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS,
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

    const store = options.store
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

    const items = await Promise.all(
      parsed.data.artifacts.map(async (artifact) => {
        const key = artifactKey({
          orgId: project.orgId,
          projectId: project.projectId,
          idempotencyKey: parsed.data.idempotencyKey,
          executionIndex: artifact.executionIndex,
          name: artifact.name,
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

    const commitSha = (request.query as { commitSha?: string }).commitSha
    if (!commitSha || !/^[0-9a-f]{7,40}$/i.test(commitSha)) {
      return reply.code(400).send({ error: 'invalid_commit_sha' })
    }

    const summary = await getRunSummaryByCommit(prisma, project.projectId, commitSha)
    if (!summary) return reply.code(200).send({ found: false })

    return reply.code(200).send({ found: true, summary, markdown: renderPrComment(summary) })
  })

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
      return reply.code(400).send({ error: 'invalid_payload' })
    }

    const content = parsed.data.content.trim()
    await prisma.project.update({
      where: { id: project.projectId },
      data: { codeowners: content.length > 0 ? content : null },
    })

    return reply.code(200).send({ ok: true })
  })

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
      return reply.code(400).send({ error: 'invalid_payload', message: parsed.error.message })
    }

    const outcome = await setQuarantine(prisma, {
      orgId: project.orgId,
      projectId: project.projectId,
      testIdentityId: (request.params as { testIdentityId: string }).testIdentityId,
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

    const query = request.query as { commitSha?: string; baseBranch?: string; strictness?: string }
    if (!query.commitSha || !/^[0-9a-f]{7,40}$/i.test(query.commitSha)) {
      return reply.code(400).send({ error: 'invalid_commit_sha' })
    }
    if (!query.baseBranch || !/^[\w./-]{1,255}$/.test(query.baseBranch)) {
      return reply.code(400).send({ error: 'invalid_base_branch' })
    }
    const strictnessValues: GateStrictness[] = ['off', 'new', 'any']
    const strictness = strictnessValues.includes(query.strictness as GateStrictness)
      ? (query.strictness as GateStrictness)
      : 'new'

    const gate = await getPrGate(prisma, project.projectId, query.commitSha, {
      baseBranch: query.baseBranch,
      strictness,
    })
    if (!gate) return reply.code(200).send({ found: false })

    return reply.code(200).send({ found: true, gate, markdown: renderGateComment(gate) })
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

  return app
}

export type { AppRouter } from './trpc/router'
