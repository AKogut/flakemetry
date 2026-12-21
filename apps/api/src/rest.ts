import {
  API_ERROR,
  flakyBoardInputSchema,
  rcaGetInputSchema,
  REST_ENDPOINTS,
  type RestAuth,
  type RestBody,
  type RestEndpoint,
  restJsonSchema,
  restParameters,
  restPathNames,
  runGetInputSchema,
  runsListInputSchema,
  testGetInputSchema,
  testHealthInputSchema,
} from '@flakemetry/contracts'
import type { PrismaClient } from '@flakemetry/db'
import {
  completeRequest,
  exportFilename,
  flakyBoard,
  getRca,
  getRun,
  getTest,
  getTestHealthMetrics,
  gzipExport,
  listRuns,
  recordExportFailure,
  startExportRecord,
  streamProjectExport,
} from '@flakemetry/queries'
import { type ObjectStore, projectArtifactPrefix } from '@flakemetry/storage'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { z } from 'zod'

import { type AuthenticatedProject, authenticateProject, hasScope } from './auth'
import { explain } from './issues'
import type { RouteDeps } from './routes/deps'

export interface ReadApiDeps {
  prisma: PrismaClient
  rateLimited: RouteDeps['rateLimited']
  store?: ObjectStore | null
}

export interface ReadContext {
  project: AuthenticatedProject
  request: FastifyRequest
  reply: FastifyReply
  prisma: PrismaClient
  store: ObjectStore | null
}

export interface ReadRoute {
  method: 'GET'
  path: string
  produces?: string
  handler: (context: ReadContext) => Promise<unknown>
}

export class NotFound extends Error {}

export class InvalidQuery extends Error {}

const valueType = (schema: z.ZodTypeAny): string => {
  const def = schema.def as { type: string; innerType?: z.ZodTypeAny }
  return def.innerType ? valueType(def.innerType) : def.type
}

const asDeclared = (schema: z.ZodTypeAny, value: unknown): unknown => {
  if (typeof value !== 'string') return value
  const type = valueType(schema)
  if (type === 'boolean') return value === 'true' ? true : value === 'false' ? false : value
  if (type !== 'number' || value.trim() === '') return value
  const number = Number(value)
  return Number.isFinite(number) ? number : value
}

const readInput = <Input extends z.ZodObject>(
  schema: Input,
  subject: string,
  path: string,
  request: FastifyRequest,
): z.infer<Input> => {
  const query = request.query as Record<string, unknown>
  const params = request.params as Record<string, string>
  const inPath = restPathNames(path)
  const raw: Record<string, unknown> = {}

  for (const [name, declared] of Object.entries(schema.shape as Record<string, z.ZodTypeAny>)) {
    if (inPath.includes(name)) {
      if (!declared.safeParse(params[name]).success) throw new NotFound(`${subject} not found`)
      raw[name] = params[name]
      continue
    }
    const value = query[name]
    if (value === undefined || value === '') continue
    raw[name] = asDeclared(declared, value)
  }

  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw new InvalidQuery(explain(parsed.error))
  return parsed.data
}

const readRoute = <Input extends z.ZodObject>(route: {
  path: string
  subject: string
  input: Input
  handler: (context: ReadContext & { input: z.infer<Input> }) => Promise<unknown>
}): ReadRoute => ({
  method: 'GET',
  path: route.path,
  handler: async (context) =>
    route.handler({
      ...context,
      input: readInput(route.input, route.subject, route.path, context.request),
    }),
})

export const READ_ROUTES: ReadRoute[] = [
  readRoute({
    path: '/v1/runs',
    subject: 'runs',
    input: runsListInputSchema,
    handler: async ({ project, prisma, input }) => listRuns(prisma, project.projectId, input),
  }),
  readRoute({
    path: '/v1/runs/:runId',
    subject: 'run',
    input: runGetInputSchema,
    handler: async ({ project, prisma, input }) => {
      const run = await getRun(prisma, project.projectId, input.runId)
      if (!run) throw new NotFound('run not found')
      return run
    },
  }),
  readRoute({
    path: '/v1/tests/:testIdentityId',
    subject: 'test',
    input: testGetInputSchema,
    handler: async ({ project, prisma, input }) => {
      const test = await getTest(
        prisma,
        project.projectId,
        input.testIdentityId,
        input.historyLimit,
      )
      if (!test) throw new NotFound('test not found')
      return test
    },
  }),
  readRoute({
    path: '/v1/flaky',
    subject: 'board',
    input: flakyBoardInputSchema,
    handler: async ({ project, prisma, input }) => flakyBoard(prisma, project.projectId, input),
  }),
  readRoute({
    path: '/v1/executions/:executionId/rca',
    subject: 'execution',
    input: rcaGetInputSchema,
    handler: async ({ project, prisma, input }) =>
      getRca(prisma, project.projectId, input.executionId),
  }),
  {
    method: 'GET',
    path: '/v1/export',
    produces: 'application/gzip',
    handler: async ({ project, request, reply, prisma, store }) => {
      const record = await prisma.project.findUnique({
        where: { id: project.projectId },
        select: { slug: true, name: true },
      })
      if (!record) throw new NotFound('project not found')

      const exportedAt = new Date()
      const requestId = await startExportRecord(prisma, {
        orgId: project.orgId,
        projectId: project.projectId,
        subject: `project "${record.name}" (${record.slug})`,
        actor: `token:${project.tokenId}`,
        artifactPrefix: projectArtifactPrefix(project.orgId, project.projectId),
      })

      const lines = streamProjectExport(prisma, {
        projectId: project.projectId,
        exportedAt,
        artifacts: store
          ? { prefix: projectArtifactPrefix(project.orgId, project.projectId), store }
          : null,
        // Swallowed rather than propagated: the archive on the wire is already correct,
        // and failing a download because the bookkeeping update did not land would be the
        // audit trail taking the data with it.
        onComplete: (summary) =>
          completeRequest(prisma, requestId, {
            rowCount: summary.rows,
            artifactCount: summary.artifacts,
          }).catch(() => undefined),
      })

      // Served as a gzip file rather than a gzip content-encoding: the archive is meant to
      // be saved and kept, and a client that transparently inflates it hands the caller a
      // file whose name says .gz and whose bytes do not.
      const archive = gzipExport(lines, async ({ error, reason }) => {
        request.log.error({ err: error, requestId }, 'the export failed')
        await recordExportFailure(prisma, requestId, reason)
      })

      return reply
        .header('content-type', 'application/gzip')
        .header(
          'content-disposition',
          `attachment; filename="${exportFilename(record.slug, exportedAt)}"`,
        )
        .send(archive)
    },
  },
  readRoute({
    path: '/v1/health',
    subject: 'metrics',
    input: testHealthInputSchema,
    handler: async ({ project, prisma, input }) =>
      getTestHealthMetrics(prisma, project.projectId, input.days, input.owner),
  }),
]

type JsonSchema = Record<string, unknown>

/**
 * zod emits `$defs` beside the schema for anything shared or recursive, but the `$ref` it
 * writes is anchored at the document root. Left where they are, every reference dangles and
 * a generated client cannot resolve it, so the definitions are hoisted to
 * `components.schemas`, the only place OpenAPI has for them. A definition with a name of its
 * own keeps it. The others are namespaced, since two endpoints would otherwise both call
 * theirs `__schema0`.
 */
const hoistDefs = (schema: JsonSchema, prefix: string, into: JsonSchema): JsonSchema => {
  const defs = schema.$defs as Record<string, unknown> | undefined
  if (!defs) return schema

  const nameOf = (name: string): string => (name.startsWith('__') ? `${prefix}_${name}` : name)
  const rest = Object.fromEntries(Object.entries(schema).filter(([key]) => key !== '$defs'))
  const renamed = (value: unknown): JsonSchema =>
    JSON.parse(
      JSON.stringify(value).replace(
        /"#\/\$defs\/([^"]+)"/g,
        (_, name: string) => `"#/components/schemas/${nameOf(name)}"`,
      ),
    ) as JsonSchema

  // The definitions are rewritten too, not only the schema quoting them: a recursive one
  // refers to itself, and copying it verbatim leaves that self-reference pointing at the
  // old name, which is a dangling ref inside the thing meant to resolve them.
  for (const [name, definition] of Object.entries(defs)) {
    define(nameOf(name), renamed(definition), into)
  }

  return renamed(rest)
}

const define = (name: string, { id: _, ...schema }: JsonSchema, into: JsonSchema): void => {
  const known = into[name]
  if (known && JSON.stringify(known) !== JSON.stringify(schema)) {
    throw new Error(`two different schemas are both named ${name}`)
  }
  into[name] = schema
}

const bodySchema = ({ name, schema }: RestBody, into: JsonSchema): JsonSchema => {
  const json = restJsonSchema(schema, 'output')
  delete json.$schema
  define(name, hoistDefs(json, name, into), into)
  return { $ref: `#/components/schemas/${name}` }
}

const SCOPE_NOTE: Record<RestAuth, string | null> = {
  none: null,
  'ingest-token': 'Needs a token carrying the "ingest" scope.',
  'read-token': 'Needs a token carrying the "read" scope.',
  'ingest-or-read-token': 'Needs a token carrying the "ingest" or the "read" scope.',
  'quarantine-token': 'Needs a token carrying the "quarantine" scope.',
  'any-token': 'Needs any project token, whatever its scopes.',
}

const LEADING_STATUS = /^`(\d{3})`/

const successStatus = (response: string): number => {
  const match = LEADING_STATUS.exec(response.trim())
  return match ? Number(match[1]) : 200
}

const readRouteByPath = new Map(READ_ROUTES.map((route) => [route.path, route]))

const parametersFor = (endpoint: RestEndpoint): unknown[] =>
  restParameters(endpoint).map(({ description, ...parameter }) => ({
    ...parameter,
    ...(description ? { description } : {}),
  }))

const RETRY_AFTER_HEADER = {
  'Retry-After': {
    description: 'Seconds to wait before the next request',
    schema: { type: 'integer', minimum: 1 },
  },
}

/**
 * Generated from `REST_ENDPOINTS` — the same table the human reference is built from — so
 * the machine-readable description covers the whole surface rather than the read half.
 * It previously came from `READ_ROUTES`, which meant ingestion, the quality gate and
 * quarantine were invisible to anything generating a client, with nothing to say so.
 */
export const openApiDocument = (version: string): Record<string, unknown> => {
  const paths: Record<string, Record<string, unknown>> = {}
  const definitions: JsonSchema = {}

  for (const endpoint of REST_ENDPOINTS) {
    const path = endpoint.path.replace(/:(\w+)/g, '{$1}')
    const route = readRouteByPath.get(endpoint.path)
    const scopeNote = SCOPE_NOTE[endpoint.auth]

    const alsoAccepts = endpoint.request?.alsoAccepts ?? []
    const bodyTypes = ['application/json', ...alsoAccepts.map((body) => body.contentType)]
    const answerIn = (types: string[], body: RestBody | undefined): JsonSchema => ({
      content: Object.fromEntries(
        types.map((type) => [
          type,
          type === 'application/json' && body ? { schema: bodySchema(body, definitions) } : {},
        ]),
      ),
    })
    const errorAnswer = (description: string, types = bodyTypes): JsonSchema => ({
      description,
      ...answerIn(types, endpoint.errorAnswer ?? API_ERROR),
    })

    const responses: Record<string, unknown> = {
      [successStatus(endpoint.response)]: {
        description: endpoint.response,
        ...answerIn(route?.produces ? [route.produces] : bodyTypes, endpoint.answer),
      },
    }
    if (endpoint.auth !== 'none') {
      responses[401] = errorAnswer('Missing or invalid token')
      if (endpoint.auth !== 'any-token') {
        responses[403] = errorAnswer('The token does not carry the required scope')
      }
      responses[429] = { ...errorAnswer('Rate limited'), headers: RETRY_AFTER_HEADER }
      responses[500] = errorAnswer('The server failed. Its log has the reason')
    }
    if (endpoint.request) {
      responses[415] = errorAnswer(`The body is not ${bodyTypes.join(' or ')}`, [
        'application/json',
      ])
    }
    for (const [status, description] of Object.entries(endpoint.errors ?? {})) {
      responses[status] = {
        ...errorAnswer(description),
        ...(status === '503' ? { headers: RETRY_AFTER_HEADER } : {}),
      }
    }

    paths[path] = {
      ...paths[path],
      [endpoint.method.toLowerCase()]: {
        operationId: endpoint.operationId,
        summary: endpoint.summary,
        ...(scopeNote ? { description: scopeNote } : {}),
        security: endpoint.auth === 'none' ? [] : [{ bearerAuth: [] }],
        parameters: parametersFor(endpoint),
        ...(endpoint.request
          ? {
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    // Inlined rather than referenced: a $ref would point where OpenAPI
                    // does not look, and a generated client cannot resolve it.
                    schema: hoistDefs(
                      restJsonSchema(endpoint.request.schema, 'input'),
                      endpoint.request.name,
                      definitions,
                    ),
                  },
                  ...Object.fromEntries(
                    alsoAccepts.map((body) => [
                      body.contentType,
                      { schema: { description: body.description } },
                    ]),
                  ),
                },
              },
            }
          : {}),
        responses,
      },
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Flakemetry API',
      version,
      license: { name: 'MIT', identifier: 'MIT' },
      description:
        'Ingestion, read and quarantine for a single project. Scopes are separate on purpose: a credential handed to a script cannot forge test data, one that reads cannot silence a failing test, and the one in every CI job carries neither.',
    },
    servers: [{ url: '/' }],
    components: {
      schemas: definitions,
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'A project token' },
      },
    },
    paths,
  }
}

export const registerReadApi = (app: FastifyInstance, deps: ReadApiDeps): void => {
  const { prisma, rateLimited } = deps
  const store = deps.store ?? null

  const authorise = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<AuthenticatedProject | null> => {
    const project = await authenticateProject(prisma, request)
    if (!project) {
      void reply.code(401).send({ error: 'unauthorized', message: 'missing or invalid token' })
      return null
    }
    if (!hasScope(project, 'read')) {
      void reply.code(403).send({
        error: 'insufficient_scope',
        message: 'this endpoint needs a token with the "read" scope',
      })
      return null
    }
    if (rateLimited(project.projectId, reply)) {
      void reply.code(429).send({ error: 'rate_limited' })
      return null
    }
    return project
  }

  for (const route of READ_ROUTES) {
    app.get(route.path, async (request, reply) => {
      const project = await authorise(request, reply)
      if (!project) return reply

      try {
        return await route.handler({ project, request, reply, prisma, store })
      } catch (error) {
        if (error instanceof NotFound) {
          return reply.code(404).send({ error: 'not_found', message: error.message })
        }
        if (error instanceof InvalidQuery) {
          return reply.code(400).send({ error: 'invalid_query', message: error.message })
        }
        throw error
      }
    })
  }

  let description: Record<string, unknown> | undefined
  app.get('/openapi.json', async (_request, reply) => {
    description ??= openApiDocument(process.env.npm_package_version ?? '0.1.0')
    reply.header('cache-control', 'public, max-age=300')
    return description
  })
}
