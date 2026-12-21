import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { OTLP_CONTENT_TYPES, REST_ENDPOINTS, TRPC_PROCEDURES } from '@flakemetry/contracts'
import type { PrismaClient } from '@flakemetry/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildApp } from '../app'
import { openApiDocument, READ_ROUTES } from '../rest'
import { appRouter } from '../trpc/router'

const app = buildApp({ prisma: {} as unknown as PrismaClient, store: null })

beforeAll(async () => {
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

// Fastify prints its routes as a tree, so nested paths like /v1/ingest/junit are
// split across lines. Read the declarations instead: that is where a new route is
// actually added, and it cannot nest away from us.
const declaredPaths = (): string[] => {
  const src = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const source = ['app.ts', ...readdirSync(join(src, 'routes')).map((file) => join('routes', file))]
    .map((file) => readFileSync(join(src, file), 'utf8'))
    .join('\n')
  const inApp = [...source.matchAll(/\bapp\.(?:get|post|put|patch|delete)\(\s*'([^']+)'/g)].map(
    (match) => match[1]!,
  )
  // The read API registers its routes from a table in rest.ts rather than inline, so a scan
  // of app.ts alone would let every one of them escape this check entirely.
  return [...inApp, ...READ_ROUTES.map((route) => route.path), '/openapi.json']
}

describe('documented API surface', () => {
  it('registers every REST endpoint the reference documents', () => {
    for (const endpoint of REST_ENDPOINTS) {
      expect(
        app.hasRoute({ method: endpoint.method, url: endpoint.path }),
        `${endpoint.method} ${endpoint.path} is documented but not registered`,
      ).toBe(true)
    }
  })

  it('documents every versioned route the app registers', () => {
    const declared = declaredPaths()

    // Guard the guard: were the scan to stop matching, the check below would pass
    // vacuously, so assert it still sees the routes we already know exist.
    for (const endpoint of REST_ENDPOINTS) {
      expect(declared, `route scanning missed ${endpoint.path}`).toContain(endpoint.path)
    }

    const documented = new Set(REST_ENDPOINTS.map((endpoint) => endpoint.path))
    const undocumented = declared.filter((path) => path.startsWith('/v1/') && !documented.has(path))
    expect(
      undocumented,
      'add these routes to REST_ENDPOINTS so the API reference covers them',
    ).toEqual([])
  })

  it('documents exactly the tRPC procedures the router exposes', () => {
    const exposed = Object.keys(appRouter._def.procedures).sort()
    const documented = TRPC_PROCEDURES.map((procedure) => procedure.name).sort()
    expect(documented).toEqual(exposed)
  })
})

describe('the machine-readable description covers the whole surface', () => {
  const document = openApiDocument('0.0.0') as {
    paths: Record<string, Record<string, { requestBody?: unknown; security?: unknown[] }>>
  }

  it('describes every documented endpoint, not only the readable half', () => {
    // It used to be generated from READ_ROUTES, so ingestion, the quality gate and
    // quarantine were invisible to anything generating a client — with nothing in the
    // document to say a client was seeing a fraction of the API.
    const missing = REST_ENDPOINTS.filter((endpoint) => {
      const path = endpoint.path.replace(/:(\w+)/g, '{$1}')
      return !document.paths[path]?.[endpoint.method.toLowerCase()]
    }).map((endpoint) => `${endpoint.method} ${endpoint.path}`)

    expect(missing).toEqual([])
  })

  it('gives every operation a name of its own', () => {
    const names = REST_ENDPOINTS.map((endpoint) => endpoint.operationId)
    expect(new Set(names).size).toBe(names.length)
  })

  it('names the body of every JSON answer', () => {
    const unnamed = REST_ENDPOINTS.filter((endpoint) => !endpoint.answer).map(({ path }) => path)
    expect(unnamed).toEqual(['/v1/export'])
  })

  it('describes the body of every endpoint that takes one', () => {
    for (const endpoint of REST_ENDPOINTS.filter((candidate) => candidate.request)) {
      const path = endpoint.path.replace(/:(\w+)/g, '{$1}')
      const operation = document.paths[path]?.[endpoint.method.toLowerCase()]
      expect(operation?.requestBody, `${endpoint.path} has no requestBody`).toBeDefined()
    }
  })

  it('says what /v1/ingest/junit refuses and how long its key may be', () => {
    const junit = document.paths['/v1/ingest/junit']?.post as {
      requestBody: {
        content: Record<string, { schema: { properties: Record<string, object> } }>
      }
      responses: Record<string, { description: string }>
    }

    expect(junit.responses['400']?.description).toMatch(
      /invalid_junit_xml.*empty_report.*invalid_payload/,
    )
    expect(
      junit.requestBody.content['application/json']?.schema.properties.idempotencyKey,
    ).toMatchObject({ minLength: 8, maxLength: 128 })
  })

  it('describes /v1/traces in both encodings it takes and answers in', () => {
    const traces = document.paths['/v1/traces']?.post as {
      requestBody: { content: Record<string, { schema?: { description?: string } }> }
      responses: Record<string, { content?: Record<string, unknown> }>
    }

    expect(Object.keys(traces.requestBody.content)).toEqual([
      OTLP_CONTENT_TYPES.json,
      OTLP_CONTENT_TYPES.protobuf,
    ])
    expect(traces.requestBody.content[OTLP_CONTENT_TYPES.protobuf]?.schema?.description).toMatch(
      /ExportTraceServiceRequest/,
    )
    expect(Object.keys(traces.responses['200']?.content ?? {})).toEqual([
      OTLP_CONTENT_TYPES.json,
      OTLP_CONTENT_TYPES.protobuf,
    ])
    expect(traces.responses['415']).toBeDefined()
  })

  it('takes exactly the content types the document lists for /v1/traces', async () => {
    const listed = Object.keys(
      (document.paths['/v1/traces']?.post as { requestBody: { content: object } }).requestBody
        .content,
    )
    for (const type of listed) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/traces',
        headers: { 'content-type': type },
        payload: type === OTLP_CONTENT_TYPES.json ? '{}' : Buffer.alloc(0),
      })
      expect([type, response.statusCode]).toEqual([type, 401])
    }
    const other = await app.inject({
      method: 'POST',
      url: '/v1/traces',
      headers: { 'content-type': 'text/plain' },
      payload: '{}',
    })
    expect(other.statusCode).toBe(415)
    expect(other.headers['accept-post']).toBe(listed.join(', '))
  })

  it('leaves the unauthenticated endpoints unauthenticated', () => {
    const health = document.paths['/health']?.get
    const ingest = document.paths['/v1/ingest']?.post

    // A document that demands a token for the liveness probe teaches people to ignore its
    // security blocks entirely.
    expect(health?.security).toEqual([])
    expect(ingest?.security).not.toEqual([])
  })

  it('lists no 403 for an endpoint any token may call', () => {
    const token = document.paths['/v1/token']?.get as {
      security?: unknown[]
      responses: Record<string, unknown>
    }

    expect(Object.keys(token.responses)).toEqual(['200', '401', '429', '500'])
  })

  it('gives each query parameter the type its contract has', () => {
    const typed = (path: string) =>
      Object.fromEntries(
        (
          (document.paths[path]?.get as { parameters: { name: string; schema: object }[] })
            .parameters ?? []
        ).map((parameter) => [parameter.name, parameter.schema]),
      )

    expect(typed('/v1/runs')).toMatchObject({
      branch: { type: 'string', minLength: 1 },
      status: { enum: ['running', 'passed', 'failed', 'canceled'] },
      since: { type: 'string', format: 'date-time' },
      cursor: { type: 'string', format: 'uuid' },
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    })
    expect(typed('/v1/flaky')).toMatchObject({
      includeQuarantined: { type: 'boolean', default: true },
      minScore: { type: 'number' },
    })
    expect(typed('/v1/runs/gate')).toMatchObject({
      commitSha: { type: 'string' },
      baseBranch: { type: 'string' },
      strictness: { enum: ['off', 'new', 'any'], default: 'new' },
    })
    expect(typed('/v1/runs/{runId}')).toMatchObject({ runId: { type: 'string', format: 'uuid' } })
  })

  it('says that every 429 has a Retry-After', () => {
    const limited = Object.values(document.paths)
      .flatMap((operations) => Object.values(operations))
      .map((operation) => (operation as { responses: Record<string, object> }).responses['429'])
      .filter((response) => response !== undefined)

    expect(limited.length).toBeGreaterThan(10)
    for (const response of limited) expect(response).toHaveProperty('headers.Retry-After')
  })

  it('declares every path parameter it names', () => {
    const undeclared: string[] = []
    for (const [path, operations] of Object.entries(document.paths)) {
      const named = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1])
      for (const [method, operation] of Object.entries(operations)) {
        const params = ((operation as { parameters?: { name: string; in: string }[] }).parameters ??
          []) as { name: string; in: string }[]
        for (const name of named) {
          if (!params.some((param) => param.name === name && param.in === 'path')) {
            undeclared.push(`${method.toUpperCase()} ${path} → ${name}`)
          }
        }
      }
    }
    // A path with an undeclared parameter is a URL no generated client can build.
    expect(undeclared).toEqual([])
  })
})

describe('the document is one OpenAPI 3.1 allows', () => {
  const document = openApiDocument('0.0.0') as {
    components: { schemas: Record<string, unknown> }
  }

  it('has no field at its root that OpenAPI does not name', () => {
    expect(Object.keys(document).sort()).toEqual([
      'components',
      'info',
      'openapi',
      'paths',
      'servers',
    ])
  })

  it('keeps shared schemas in components, under names OpenAPI accepts', () => {
    const names = Object.keys(document.components.schemas)
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) expect(name).toMatch(/^[a-zA-Z0-9._-]+$/)
  })

  it('points every reference at components', () => {
    const text = JSON.stringify(document)
    const refs = [...text.matchAll(/"\$ref":"([^"]+)"/g)].map((match) => match[1]!)
    expect(refs.filter((ref) => !ref.startsWith('#/components/schemas/'))).toEqual([])
    expect(text).not.toContain('"$defs"')
  })
})

describe('every reference in the document resolves', () => {
  it('has no schema that refers to itself, which generated TypeScript cannot express', () => {
    const { components } = openApiDocument('0.0.0') as {
      components: { schemas: Record<string, unknown> }
    }
    const refersTo = (name: string): string[] =>
      [
        ...JSON.stringify(components.schemas[name]).matchAll(/"#\/components\/schemas\/([^"]+)"/g),
      ].map((match) => match[1]!)
    const reaches = (name: string, target: string, seen = new Set<string>()): boolean =>
      refersTo(name).some((next) => {
        if (next === target) return true
        if (seen.has(next)) return false
        seen.add(next)
        return reaches(next, target, seen)
      })

    expect(Object.keys(components.schemas).filter((name) => reaches(name, name))).toEqual([])
  })

  it('leaves no $ref pointing at nothing', () => {
    const document = openApiDocument('0.0.0') as Record<string, unknown>
    const text = JSON.stringify(document)
    const refs = [...text.matchAll(/"\$ref":"#\/([^"]+)"/g)].map((match) => match[1] ?? '')

    // zod emits $defs beside a recursive schema while anchoring the $ref at the document
    // root. Left alone every one of these dangles, and a generated client stops there.
    const unresolved = refs.filter((pointer) => {
      let node: unknown = document
      for (const segment of pointer.split('/')) {
        if (typeof node !== 'object' || node === null) return true
        node = (node as Record<string, unknown>)[segment.replaceAll('~1', '/')]
      }
      return node === undefined
    })

    expect(unresolved, 'these $refs point where the document has nothing').toEqual([])
  })

  it('actually has references to check', () => {
    // Guard the guard: the recursive attribute schema is what produces them, so if the
    // count ever reaches zero this test has stopped meaning anything.
    const text = JSON.stringify(openApiDocument('0.0.0'))
    expect(text).toContain('"$ref"')
  })
})
