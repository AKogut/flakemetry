import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import type { FastifyInstance } from 'fastify'
import { afterEach, expect, vi } from 'vitest'

import type * as App from '../app'
import { openApiDocument } from '../rest'

interface Answer {
  content?: Record<string, { schema?: { $ref: string } }>
}

interface Document {
  paths: Record<string, Record<string, { responses: Record<string, Answer> } | undefined>>
}

const DOCUMENT = 'openapi'

const closed = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(closed)
  if (typeof node !== 'object' || node === null) return node
  const copy = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, closed(value)]))
  return copy.type === 'object' && 'properties' in copy
    ? { additionalProperties: false, ...copy }
    : copy
}

const document = openApiDocument('0.0.0') as unknown as Document
const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats.default(ajv)
ajv.addSchema(closed(document) as object, DOCUMENT)

const problemWith = (
  method: string,
  url: string | undefined,
  status: number,
  type: string,
  payload: unknown,
): string | null => {
  const responses =
    document.paths[url?.replace(/:(\w+)/g, '{$1}') ?? '']?.[method.toLowerCase()]?.responses
  if (!responses) return null

  const answer = responses[status]
  if (!answer) return 'this status is not in /openapi.json'
  const content = answer.content?.[type]
  if (!content) return `/openapi.json does not list ${type} for it`
  if (!content.schema || typeof payload !== 'string') return null

  const isDescribed = ajv.compile({ $ref: `${DOCUMENT}${content.schema.$ref}` })
  if (isDescribed(JSON.parse(payload))) return null
  return `it is not what /openapi.json describes: ${ajv.errorsText(isDescribed.errors)}, ${JSON.stringify(isDescribed.errors?.map(({ params }) => params))}`
}

const problems: string[] = []

const watch = (app: FastifyInstance): FastifyInstance => {
  app.addHook('onSend', async (request, reply, payload) => {
    const type = String(reply.getHeader('content-type') ?? '').split(';')[0]!
    const { url } = request.routeOptions
    const problem = problemWith(request.method, url, reply.statusCode, type, payload)
    if (problem) problems.push(`${request.method} ${url} answered ${reply.statusCode}: ${problem}`)
    return payload
  })
  return app
}

vi.mock('../app', async (original) => {
  const actual = await original<typeof App>()
  return {
    ...actual,
    buildApp: (...options: Parameters<typeof actual.buildApp>) =>
      watch(actual.buildApp(...options)),
  }
})

afterEach(() => {
  expect(problems.splice(0)).toEqual([])
})
