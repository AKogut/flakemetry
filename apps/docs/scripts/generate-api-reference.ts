import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const AUTH_LABELS: Record<string, string> = {
  none: 'none',
  'ingest-token': 'project token with the `ingest` scope (`Authorization: Bearer …`)',
  'read-token': 'project token with the `read` scope (`Authorization: Bearer …`)',
  'ingest-or-read-token':
    'project token with the `ingest` or the `read` scope (`Authorization: Bearer …`)',
  'quarantine-token': 'project token with the `quarantine` scope (`Authorization: Bearer …`)',
  'any-token': 'any project token, whatever its scopes (`Authorization: Bearer …`)',
}

import {
  API_ERROR,
  OTLP_GRPC,
  REST_ENDPOINTS,
  type RestBody,
  type RestEndpoint,
  restJsonSchema,
  restParameters,
  TRPC_PROCEDURES,
} from '@flakemetry/contracts'
interface JsonSchemaNode {
  type?: string | string[]
  description?: string
  enum?: unknown[]
  const?: unknown
  format?: string
  items?: JsonSchemaNode
  properties?: Record<string, JsonSchemaNode>
  required?: string[]
  anyOf?: JsonSchemaNode[]
  oneOf?: JsonSchemaNode[]
  additionalProperties?: boolean | JsonSchemaNode
  $ref?: string
  $defs?: Record<string, JsonSchemaNode>
}

const ownName = (node: JsonSchemaNode): string | undefined => {
  const name = node.$ref?.split('/').at(-1)
  return name?.startsWith('__') ? undefined : name
}

const answers = new Map<string, JsonSchemaNode>()

const linkTo = (name: string): string => `[\`${name}\`](#${name.toLowerCase()})`

const describeType = (node: JsonSchemaNode | undefined): string => {
  if (!node) return 'unknown'
  const name = ownName(node)
  if (name && answers.has(name)) return linkTo(name)
  if (node.enum) return node.enum.map((value) => `\`${JSON.stringify(value)}\``).join(' \\| ')
  if (node.const !== undefined) return `\`${JSON.stringify(node.const)}\``
  if (node.anyOf) {
    const parts = node.anyOf.filter((entry) => entry.type !== 'null').map(describeType)
    const nullable = node.anyOf.some((entry) => entry.type === 'null')
    return nullable ? `${parts.join(' \\| ')} \\| null` : parts.join(' \\| ')
  }
  if (node.$ref) return 'object'
  if (node.type === 'array') {
    const item = describeType(node.items)
    return item.includes(' ') && !item.startsWith('string (') ? `(${item})[]` : `${item}[]`
  }
  if (node.type === 'object') return 'object'
  if (Array.isArray(node.type)) return node.type.join(' \\| ')
  if (node.format === 'date-time' || node.format === 'uuid') return `string (${node.format})`
  return node.type ?? 'unknown'
}

const noteOf = (node: JsonSchemaNode): string =>
  node.description ?? node.anyOf?.find((option) => option.description)?.description ?? ''

const fieldsTable = (
  { properties = {}, required = [] }: JsonSchemaNode,
  requiredColumn: string,
): string =>
  [
    `| Field | Type | ${requiredColumn} | Notes |`,
    '| --- | --- | --- | --- |',
    ...Object.entries(properties).map(
      ([field, node]) =>
        `| \`${field}\` | ${describeType(node)} | ${required.includes(field) ? 'yes' : 'no'} | ${noteOf(node)} |`,
    ),
  ].join('\n')

const fieldTable = ({ name, schema }: RestBody): string => {
  const json: JsonSchemaNode = restJsonSchema(schema, 'input')
  return json.properties ? [`**${name}**`, '', fieldsTable(json, 'Required'), ''].join('\n') : ''
}

const optionsOf = (node: JsonSchemaNode): JsonSchemaNode[] =>
  [node, ...(node.oneOf ?? []), ...(node.anyOf ?? [])].filter((option) => option.properties)

const collectAnswer = ({ name, schema }: RestBody): void => {
  const { $defs = {}, ...json } = restJsonSchema(schema, 'output') as JsonSchemaNode
  for (const [own, node] of [[name, json] as const, ...Object.entries($defs)]) {
    const isDescribed = optionsOf(node).length > 0 || node.anyOf?.some(ownName)
    if (isDescribed && !own.startsWith('__') && own !== 'JsonValue') answers.set(own, node)
  }
}

const answerSection = ([name, node]: [string, JsonSchemaNode]): string => {
  const tables = optionsOf(node).map((option) => fieldsTable(option, 'Always there'))
  const body = tables.length > 0 ? tables.join('\n\nor\n\n') : describeType(node)
  return [`#### \`${name}\``, '', body, ''].join('\n')
}

const parameterTable = (endpoint: RestEndpoint): string[] => {
  const parameters = restParameters(endpoint)
  if (parameters.length === 0) return []
  return [
    '**Parameters**',
    '',
    '| Parameter | In | Type | Required | Notes |',
    '| --- | --- | --- | --- | --- |',
    ...parameters.map(
      (parameter) =>
        `| \`${parameter.name}\` | ${parameter.in} | ${describeType(parameter.schema)} | ${parameter.required ? 'yes' : 'no'} | ${parameter.description ?? ''} |`,
    ),
    '',
  ]
}

const endpointSection = (endpoint: RestEndpoint): string => {
  const lines = [
    `### \`${endpoint.method} ${endpoint.path}\``,
    '',
    endpoint.summary,
    '',
    `**Auth:** ${AUTH_LABELS[endpoint.auth]}`,
    '',
    ...parameterTable(endpoint),
    `**Returns:** ${endpoint.response}`,
    '',
    ...(endpoint.answer && answers.has(endpoint.answer.name)
      ? [`**Body:** ${linkTo(endpoint.answer.name)}`, '']
      : []),
    ...Object.entries(endpoint.errors ?? {}).flatMap(([status, reason]) => [
      `**\`${status}\`:** ${reason}`,
      '',
    ]),
  ]
  if (endpoint.request) {
    const alsoAccepts = endpoint.request.alsoAccepts ?? []
    if (alsoAccepts.length > 0) {
      const others = alsoAccepts.map((body) => `\`${body.contentType}\``).join(', ')
      lines.push(
        `**Content types:** \`application/json\` with the fields below, or ${others}.`,
        '',
        ...alsoAccepts.map((body) => `- \`${body.contentType}\`: ${body.description}`),
        '',
      )
    }
    lines.push(fieldTable(endpoint.request))
  }
  return lines.join('\n')
}

for (const { answer, errorAnswer } of REST_ENDPOINTS) {
  if (answer) collectAnswer(answer)
  if (errorAnswer) collectAnswer(errorAnswer)
}
collectAnswer(API_ERROR)

const render = (): string =>
  [
    '---',
    'outline: [2, 3]',
    '---',
    '',
    '# API reference',
    '',
    '::: warning Generated file',
    'This page is generated from the zod contracts and the router definitions at build time.',
    'Edit `packages/contracts/src/rest.ts` or the schemas themselves, not this page.',
    ':::',
    '',
    'Flakemetry exposes two surfaces: a **REST API** for ingestion and CI integrations,',
    'authenticated with a per-project ingest token, and a **tRPC API** for queries from TypeScript.',
    'OpenTelemetry traces can also come in over **OTLP/gRPC**.',
    '',
    '## REST',
    '',
    'Request and response bodies are JSON unless an endpoint names another content type.',
    'Write endpoints validate against the schemas below and reject anything that does not match,',
    'so a malformed upload fails fast rather than corrupting history.',
    '',
    'An endpoint that takes the id of a run, a test or an execution answers `404` when the id is not a',
    'UUID. Every `429` has a `Retry-After` header with the number of seconds to wait.',
    '',
    `An error has the body ${linkTo(API_ERROR.name)}. The same description for a machine is at`,
    '`/openapi.json` of your server, in OpenAPI 3.1. It needs no token, so a client can be generated',
    'from it, such as the types of `npx openapi-typescript https://<your-api>/openapi.json -o api.ts`.',
    '',
    ...REST_ENDPOINTS.map(endpointSection),
    '### What the answers hold',
    '',
    'A later release can add a field to an answer, so a client has to ignore the fields it does not know.',
    '',
    ...[...answers].map(answerSection),
    '## OTLP over gRPC',
    '',
    `With \`FLAKEMETRY_OTLP_GRPC_PORT\` set, ${OTLP_GRPC.conventionalPort} by convention, the API also serves`,
    `\`${OTLP_GRPC.traceExportMethod}\` over gRPC, the method of the OTLP trace service in`,
    'opentelemetry-proto 1.11.1. It takes the `ExportTraceServiceRequest` that `/v1/traces` takes as',
    'protobuf and hands it to the same code, so the answers mean the same: an',
    '`ExportTraceServiceResponse` whose `partial_success` counts the spans it could not keep, or a status.',
    '',
    `**Auth:** ${AUTH_LABELS['ingest-token']?.replace('`Authorization: Bearer …`', '`authorization: Bearer …` metadata')}`,
    '',
    '| Status | When |',
    '| --- | --- |',
    '| `OK` | Accepted |',
    '| `INVALID_ARGUMENT` | A message that does not decode, or spans that do not map |',
    '| `UNAUTHENTICATED` | A missing or invalid token |',
    '| `PERMISSION_DENIED` | A token without the `ingest` scope |',
    '| `RESOURCE_EXHAUSTED` | A rate limit, with `RetryInfo`; or a message over the size limit, without it |',
    '| `UNAVAILABLE` | Backpressure, with `RetryInfo` |',
    '',
    '## tRPC',
    '',
    'Typed queries for TypeScript code. Every procedure is scoped to the project the token belongs to.',
    '',
    ...TRPC_PROCEDURES.map((procedure) =>
      [
        `### \`${procedure.name}\``,
        '',
        procedure.summary,
        '',
        procedure.input ? fieldTable(procedure.input) : '',
      ].join('\n'),
    ),
  ].join('\n')

const outputPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'reference', 'api.md')

writeFileSync(outputPath, `${render()}\n`)
process.stdout.write(`generated ${outputPath}\n`)
