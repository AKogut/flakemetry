import { z, type ZodObject, type ZodTypeAny } from 'zod'

import {
  apiErrorSchema,
  codeownersAnswerSchema,
  livenessSchema,
  notificationRoutingAnswerSchema,
  otlpTraceAnswerSchema,
  otlpTraceErrorSchema,
  quarantineAnswerSchema,
  runGateAnswerSchema,
  runSummaryAnswerSchema,
  tokenAnswerSchema,
} from './answers'
import { idSchema, JSON_VALUE_ID, MAX_NESTING } from './common'
import { notificationRoutingSchema } from './config'
import {
  artifactPresignRequestSchema,
  artifactPresignResponseSchema,
  codeownersUploadSchema,
  ingestAckSchema,
  ingestRunBatchSchema,
  junitIngestSchema,
  MAX_DURATION_MS,
  MAX_REQUEST_BYTES,
  MAX_STORED_INTEGER,
  quarantineSetSchema,
} from './ingestion'
import { OTLP_CONTENT_TYPES, otlpTraceRequestSchema } from './otel'
import { pluginIngestRequestSchema } from './plugin'
import {
  flakyBoardInputSchema,
  flakyBoardResultSchema,
  rcaGetInputSchema,
  rcaGetResultSchema,
  runDetailSchema,
  runGateInputSchema,
  runGetInputSchema,
  runsListInputSchema,
  runsListResultSchema,
  runSummaryInputSchema,
  testDetailSchema,
  testGetInputSchema,
  testHealthInputSchema,
  testHealthResultSchema,
} from './query'

export type RestAuth =
  'none' | 'ingest-token' | 'read-token' | 'ingest-or-read-token' | 'quarantine-token' | 'any-token'

export interface RestBodyEncoding {
  contentType: string
  description: string
}

export interface RestBody {
  name: string
  schema: ZodTypeAny
}

export interface RestEndpoint {
  method: 'GET' | 'POST' | 'PUT'
  path: string
  operationId: string
  summary: string
  auth: RestAuth
  parameters?: ZodObject
  request?: RestBody & { alsoAccepts?: readonly RestBodyEncoding[] }
  response: string
  answer?: RestBody
  errorAnswer?: RestBody
  errors?: Readonly<Record<number, string>>
}

export interface RestParameter {
  name: string
  in: 'path' | 'query'
  required: boolean
  description: string | null
  schema: Record<string, unknown>
}

export const API_ERROR: RestBody = { name: 'ApiError', schema: apiErrorSchema }

export const restJsonSchema = (
  schema: ZodTypeAny,
  io: 'input' | 'output',
): Record<string, unknown> => {
  const json = z.toJSONSchema(schema, {
    io,
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      const { type } = zodSchema._zod.def
      if (type === 'date') {
        jsonSchema.type = 'string'
        jsonSchema.format = 'date-time'
      }
      if (io === 'output' && type === 'object' && jsonSchema.additionalProperties === false) {
        delete jsonSchema.additionalProperties
      }
    },
  })
  if (json.$defs?.[JSON_VALUE_ID]) json.$defs[JSON_VALUE_ID] = { description: 'Any JSON value' }
  return json as Record<string, unknown>
}

export const restPathNames = (path: string): string[] =>
  [...path.matchAll(/:(\w+)/g)].map((match) => match[1]!)

export const restParameters = (
  endpoint: Pick<RestEndpoint, 'path' | 'parameters'>,
): RestParameter[] => {
  const inPath = restPathNames(endpoint.path)
  const json: { properties?: object; required?: string[] } = endpoint.parameters
    ? restJsonSchema(endpoint.parameters, 'input')
    : {}
  const properties = (json.properties ?? {}) as Record<string, Record<string, unknown>>
  const required = new Set(json.required ?? [])

  const undeclared = inPath.filter((name) => !(name in properties))
  const declared = Object.entries(properties).map(([name, property]): RestParameter => {
    const { description, ...schema } = property
    const isInPath = inPath.includes(name)
    return {
      name,
      in: isInPath ? 'path' : 'query',
      required: isInPath || required.has(name),
      description: typeof description === 'string' ? description : null,
      schema,
    }
  })
  return [
    ...undeclared.map((name): RestParameter => ({
      name,
      in: 'path',
      required: true,
      description: null,
      schema: { type: 'string' },
    })),
    ...declared.filter((parameter) => parameter.in === 'path'),
    ...declared.filter((parameter) => parameter.in === 'query'),
  ]
}

const INVALID_QUERY = '`invalid_query` when a query parameter does not match its type'
const INVALID_BODY = '`invalid_payload` with the list of `issues` when a field cannot be stored'
const TOO_LARGE = `The body is larger than ${MAX_REQUEST_BYTES / 1024 / 1024} MiB`
const QUEUE_IS_FULL =
  '`backpressure` when too many runs already wait to be processed. Send it again after the number of seconds in `Retry-After`'
const UNKNOWN_RUN = 'No run of this project has this id, or it is not a UUID'
const UNKNOWN_TEST = 'No test of this project has this id, or it is not a UUID'
const INVALID_RUN = `\`invalid_payload\` with the list of \`issues\`, each with the \`path\` of the field and a \`message\`, when the run cannot be stored. A run or a test can last at most ${MAX_DURATION_MS} ms, about 24.8 days, \`attempt\`, \`prNumber\`, \`shardIndex\` and \`shardTotal\` can be at most ${MAX_STORED_INTEGER}, a run and its tests cannot start before the year 2000 or more than one day ahead of now, and \`params\` and \`attributes\` can hold at most ${MAX_NESTING} levels of objects and arrays. A \`branch\` or a \`ciRunId\` of more than 1,000 bytes is stored cut, and a filter by the whole branch finds it`

export const REST_ENDPOINTS: readonly RestEndpoint[] = [
  {
    method: 'GET',
    path: '/health',
    operationId: 'getLiveness',
    summary: 'Liveness probe. Used by containers and load balancers.',
    auth: 'none',
    response: '`{ status: "ok", service: "api" }`',
    answer: { name: 'Liveness', schema: livenessSchema },
  },
  {
    method: 'POST',
    path: '/v1/ingest',
    operationId: 'ingestRun',
    summary:
      'Ingest one test run. Validated and enqueued, then acknowledged immediately — this never blocks CI.',
    auth: 'ingest-token',
    request: { name: 'IngestRunBatch', schema: ingestRunBatchSchema },
    response:
      '`202` with `{ receiptId, acceptedExecutions, deduplicated }`. `deduplicated` is true when a run with this `idempotencyKey` was sent before',
    answer: { name: 'IngestAck', schema: ingestAckSchema },
    errors: { 400: INVALID_RUN, 413: TOO_LARGE, 503: QUEUE_IS_FULL },
  },
  {
    method: 'POST',
    path: '/v1/ingest/junit',
    operationId: 'ingestJunit',
    summary:
      'Ingest a JUnit XML report directly, for CI that cannot run the CLI. It is read by the same parser as `flakemetry junit` and checked before it is queued. A report of more than 5000 executions is stored in parts of one CI run, as the CLI sends it. Paths are stored as they are in the report, and they are part of what a test is known by. So take the folder of the checkout off the absolute paths that PHPUnit and `node --test` write, or the same test is another test in another folder.',
    auth: 'ingest-token',
    request: { name: 'JunitIngestRequest', schema: junitIngestSchema },
    response:
      '`202` with `{ receiptId, acceptedExecutions, deduplicated }`. For a report stored in parts, `receiptId` is the one of the first part',
    answer: { name: 'IngestAck', schema: ingestAckSchema },
    errors: {
      400: '`invalid_junit_xml` when the report is not XML that can be read, `empty_report` when it has no test cases, `invalid_payload` with the list of `issues` when a field cannot be stored',
      413: TOO_LARGE,
      503: QUEUE_IS_FULL,
    },
  },
  {
    method: 'POST',
    path: '/v1/ingest/plugin/:name',
    operationId: 'ingestWithPlugin',
    summary:
      'Ingest a report in a format an ingestion plugin understands. The named plugin parses `content` on the server into the same run batch as every other route; `404` lists the plugins that are loaded.',
    auth: 'ingest-token',
    request: { name: 'PluginIngestRequest', schema: pluginIngestRequestSchema },
    response: '`202` with `{ receiptId, acceptedExecutions, deduplicated }`',
    answer: { name: 'IngestAck', schema: ingestAckSchema },
    errors: {
      400: '`invalid_payload` with the list of `issues` when a field cannot be stored, `empty_report` when the plugin finds no test cases',
      404: '`unknown_plugin` with the names of the plugins that are loaded in `available`',
      413: TOO_LARGE,
      422: '`plugin_failed` when the plugin throws or takes too long, `invalid_plugin_output` with the list of `issues` when what it returns cannot be stored',
      503: QUEUE_IS_FULL,
    },
  },
  {
    method: 'POST',
    path: '/v1/traces',
    operationId: 'exportTraces',
    summary:
      'OTLP/HTTP trace ingestion for reporters and OpenTelemetry SDKs that emit spans directly, as JSON or binary protobuf, with or without gzip. Both are mapped to the same run batch. A run may arrive in several exports: its spans are held by trace id until the `test.run` span has arrived and the rest of the run has had time to follow, then assembled into one batch. Any other content type gets `415` naming these two. The same service is served over gRPC on a port of its own when the API is configured for it, below.',
    auth: 'ingest-token',
    request: {
      name: 'OtlpTraceRequest',
      schema: otlpTraceRequestSchema,
      alsoAccepts: [
        {
          contentType: OTLP_CONTENT_TYPES.protobuf,
          description:
            'the same `ExportTraceServiceRequest` in the binary protobuf encoding, as `http/protobuf` exporters send it (opentelemetry-proto 1.11.1).',
        },
      ],
    },
    response:
      '`200` with an `ExportTraceServiceResponse` in the encoding of the request, whose `partialSuccess` counts the spans it could not keep and says why. A protobuf request that fails gets a `google.rpc.Status` with the reason',
    answer: { name: 'OtlpTraceAnswer', schema: otlpTraceAnswerSchema },
    errorAnswer: { name: 'OtlpTraceError', schema: otlpTraceErrorSchema },
    errors: {
      400: 'when the trace cannot be read or stored. `partialSuccess.errorMessage` names the span and the field',
      413: TOO_LARGE,
      503: 'when too many runs or spans already wait to be processed. Exporters send the spans again on their own',
    },
  },
  {
    method: 'POST',
    path: '/v1/artifacts/presign',
    operationId: 'presignArtifacts',
    summary:
      'Request a presigned upload URL so a reporter can push screenshots, video and traces straight to object storage.',
    auth: 'ingest-token',
    request: { name: 'ArtifactPresignRequest', schema: artifactPresignRequestSchema },
    response:
      '`200` with `{ items }`: one `{ executionIndex, name, key, uploadUrl }` for each artifact, in the order asked and with a `key` of its own',
    answer: { name: 'ArtifactPresignResponse', schema: artifactPresignResponseSchema },
    errors: {
      400: '`invalid_payload` with the list of `issues`, such as a name longer than 1,024 characters',
      413: TOO_LARGE,
      415: '`unsupported_content_type` when artifacts of the type in `contentType` are not stored. The body itself has to be JSON',
      501: '`artifacts_disabled` when the server has no object storage',
    },
  },
  {
    method: 'GET',
    path: '/v1/runs/summary',
    operationId: 'getRunSummary',
    parameters: runSummaryInputSchema,
    summary: 'Roll-up for one commit, used by the PR comment action.',
    auth: 'ingest-or-read-token',
    response:
      '`200` with `{ found, summary, markdown }`, or `{ found: false, progress }` while no run of the commit is processed. `summary.progress` says what is still to come: `queuedBatches`, the `missingShards` of a sharded run, `failedBatches` that could not be processed, and a `reason` in words. `waiting` is true while it makes sense to ask again',
    answer: { name: 'RunSummaryAnswer', schema: runSummaryAnswerSchema },
    errors: { 400: '`invalid_commit_sha`' },
  },
  {
    method: 'GET',
    path: '/v1/runs/gate',
    operationId: 'getRunGate',
    parameters: runGateInputSchema,
    summary:
      'Quality-gate verdict for a commit: which failures are new versus already flaky on the base branch.',
    auth: 'ingest-or-read-token',
    response:
      '`200` with `{ found, gate, markdown }`: the verdict and the classification of each test, or `{ found: false, progress }` while no run of the commit is processed. The verdict covers what is processed so far, and `gate.progress` says what is still to come, in the same form as in the summary',
    answer: { name: 'RunGateAnswer', schema: runGateAnswerSchema },
    errors: { 400: '`invalid_commit_sha`, `invalid_base_branch` or `invalid_strictness`' },
  },
  {
    method: 'PUT',
    path: '/v1/codeowners',
    operationId: 'uploadCodeowners',
    summary: 'Upload the repository CODEOWNERS file so tests can be attributed to their owners.',
    auth: 'ingest-token',
    request: { name: 'CodeownersUpload', schema: codeownersUploadSchema },
    response: '`{ ok: true }`',
    answer: { name: 'CodeownersAnswer', schema: codeownersAnswerSchema },
    errors: {
      400: '`invalid_payload` with the reason when the file is not text in UTF-8 or is larger than 200,000 characters',
      413: TOO_LARGE,
    },
  },
  {
    method: 'PUT',
    path: '/v1/notifications/routing',
    operationId: 'setNotificationRouting',
    summary:
      'Upload notification routing from `flakemetry.yml`, replacing the config-managed channels.',
    auth: 'ingest-token',
    request: { name: 'NotificationRouting', schema: notificationRoutingSchema },
    response: '`{ ok: true, channels }`',
    answer: { name: 'NotificationRoutingAnswer', schema: notificationRoutingAnswerSchema },
    errors: { 400: INVALID_BODY, 413: TOO_LARGE },
  },
  {
    method: 'POST',
    path: '/v1/tests/:testIdentityId/quarantine',
    operationId: 'setQuarantine',
    parameters: z.object({ testIdentityId: idSchema.describe('Test identity id') }),
    summary:
      'Quarantine a test, release it, or hand it back to the scorer. A `quarantined` or `released` decision is a person overriding the automation, and the scorer stops moving that test until `auto` returns it.',
    auth: 'quarantine-token',
    request: { name: 'QuarantineSetRequest', schema: quarantineSetSchema },
    response: '`{ quarantined, override, changed }`',
    answer: { name: 'QuarantineAnswer', schema: quarantineAnswerSchema },
    errors: {
      400: '`invalid_payload` with the reason in `message`',
      404: UNKNOWN_TEST,
      413: TOO_LARGE,
    },
  },
  {
    method: 'GET',
    path: '/v1/token',
    operationId: 'getToken',
    summary:
      'The scopes the calling token carries, so a client can tell what it is allowed to do before it tries. Any valid token may ask.',
    auth: 'any-token',
    response: '`{ scopes }`, the scopes the token carries',
    answer: { name: 'TokenAnswer', schema: tokenAnswerSchema },
  },
  {
    method: 'GET',
    path: '/openapi.json',
    operationId: 'getOpenApiDocument',
    summary: 'Machine-readable description of this API, generated from the route table.',
    auth: 'none',
    response: 'An OpenAPI 3.1 document',
    answer: { name: 'OpenApiDocument', schema: z.record(z.string(), z.unknown()) },
  },
  {
    method: 'GET',
    path: '/v1/runs',
    operationId: 'listRuns',
    parameters: runsListInputSchema,
    summary: 'List runs newest first, cursor-paginated.',
    auth: 'read-token',
    response: '`{ items, nextCursor }`',
    answer: { name: 'RunsListResult', schema: runsListResultSchema },
    errors: { 400: INVALID_QUERY },
  },
  {
    method: 'GET',
    path: '/v1/runs/:runId',
    operationId: 'getRun',
    parameters: runGetInputSchema,
    summary: 'One run with its execution counts.',
    auth: 'read-token',
    response: 'A run',
    answer: { name: 'RunDetail', schema: runDetailSchema },
    errors: { 404: UNKNOWN_RUN },
  },
  {
    method: 'GET',
    path: '/v1/tests/:testIdentityId',
    operationId: 'getTest',
    parameters: testGetInputSchema,
    summary: 'One test identity with its recent execution history.',
    auth: 'read-token',
    response: 'A test identity',
    answer: { name: 'TestDetail', schema: testDetailSchema },
    errors: { 400: INVALID_QUERY, 404: UNKNOWN_TEST },
  },
  {
    method: 'GET',
    path: '/v1/flaky',
    operationId: 'listFlakyTests',
    parameters: flakyBoardInputSchema,
    summary: 'The flaky board: scored tests, worst first.',
    auth: 'read-token',
    response: '`{ items }`',
    answer: { name: 'FlakyBoardResult', schema: flakyBoardResultSchema },
    errors: { 400: INVALID_QUERY },
  },
  {
    method: 'GET',
    path: '/v1/executions/:executionId/rca',
    operationId: 'getRca',
    parameters: rcaGetInputSchema,
    summary: 'Root-cause analysis for one execution, when there is one.',
    auth: 'read-token',
    response:
      'An RCA report, or `null` when this project has no analysis for that execution or does not know it',
    answer: { name: 'RcaGetResult', schema: rcaGetResultSchema },
    errors: { 404: 'The id is not a UUID' },
  },
  {
    method: 'GET',
    path: '/v1/health',
    operationId: 'getTestHealth',
    parameters: testHealthInputSchema,
    summary: 'Project health metrics over a window.',
    auth: 'read-token',
    response: 'Health metrics',
    answer: { name: 'TestHealthResult', schema: testHealthResultSchema },
    errors: { 400: INVALID_QUERY },
  },
  {
    method: 'GET',
    path: '/v1/export',
    operationId: 'exportProject',
    summary:
      'Every row this project holds, streamed as a gzipped NDJSON archive: a manifest line, one line per row, an artifact inventory and a closing summary. Ingest token hashes and webhook signing secrets are left out. When the export fails on the way, the connection is closed and the archive has no summary line.',
    auth: 'read-token',
    response:
      '`application/gzip`, saved as `flakemetry-<project>-<date>.ndjson.gz`. The addresses of notification channels and the audit log are left out too',
  },
]

export interface TrpcProcedure {
  name: string
  summary: string
  input?: { name: string; schema: ZodTypeAny }
}

export const TRPC_PROCEDURES: readonly TrpcProcedure[] = [
  {
    name: 'runs.list',
    summary: 'Paginated run history, filterable by branch, status and time range.',
    input: { name: 'RunsListInput', schema: runsListInputSchema },
  },
  {
    name: 'run.get',
    summary: 'One run with its executions.',
    input: { name: 'RunGetInput', schema: runGetInputSchema },
  },
  {
    name: 'test.get',
    summary: 'One test identity: score, reason codes, stitch history and recent executions.',
    input: { name: 'TestGetInput', schema: testGetInputSchema },
  },
  {
    name: 'flaky.board',
    summary: 'The flaky board — tests ranked by score, optionally scoped to an owner.',
    input: { name: 'FlakyBoardInput', schema: flakyBoardInputSchema },
  },
  {
    name: 'rca.get',
    summary: 'The root-cause report for one execution, when one exists.',
    input: { name: 'RcaGetInput', schema: rcaGetInputSchema },
  },
  {
    name: 'health.metrics',
    summary:
      'Tests that passed on a retry, tests crossing the quarantine bar and how long they stayed above it, and the quarantine backlog, optionally per team.',
    input: { name: 'TestHealthInput', schema: testHealthInputSchema },
  },
]
