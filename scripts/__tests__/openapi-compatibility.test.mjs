import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { compareDocuments, sortOut } from '../openapi-compatibility.mjs'

const SCRIPT = fileURLToPath(new URL('../openapi-compatibility.mjs', import.meta.url))

const json = (schema) => ({ content: { 'application/json': { schema } } })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
})
const text = { type: 'string' }
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] })

const operation = (overrides = {}) => ({
  operationId: 'getRun',
  description: 'Needs a token carrying the "read" scope.',
  security: [{ bearerAuth: [] }],
  parameters: [],
  responses: { 200: { description: 'The run' } },
  ...overrides,
})

const documentOf = (overrides, schemas = {}) => ({
  components: { schemas },
  paths: { '/v1/run': { post: operation(overrides) } },
})

const compare = (before, after, oldSchemas, newSchemas = oldSchemas) =>
  compareDocuments(documentOf(before, oldSchemas), documentOf(after, newSchemas))

const compareAnswer = (before, after, ...schemas) =>
  compare({ responses: { 200: json(before) } }, { responses: { 200: json(after) } }, ...schemas)

const compareBody = (before, after, ...schemas) =>
  compare(
    { requestBody: { required: true, ...json(before) } },
    { requestBody: { required: true, ...json(after) } },
    ...schemas,
  )

const breaksWith = (found, ...lines) =>
  assert.deepEqual(found, { breaks: lines.map((line) => `POST /v1/run${line}`), notes: [] })

describe('an answer that a client reads', () => {
  it('may gain a field', () => {
    breaksWith(compareAnswer(object({ id: text }), object({ id: text, title: text })))
  })

  it('may not lose a field, nor stop promising it', () => {
    breaksWith(
      compareAnswer(object({ id: text, title: text }), object({ id: text })),
      ', 200 title: it is gone',
    )
    breaksWith(compareAnswer(object({ title: text }, []), object({})), ', 200 title: it is gone')
    breaksWith(
      compareAnswer(object({ title: text }), object({ title: text }, [])),
      ', 200 title: it can be missing now',
    )
  })

  it('may not change the type of a field, wherever it stands', () => {
    breaksWith(
      compareAnswer(
        object({ tests: { type: 'array', items: object({ score: { type: 'number' } }) } }),
        object({ tests: { type: 'array', items: object({ score: text }) } }),
      ),
      ', 200 tests[].score: it is string now, it was number',
    )
    breaksWith(
      compareAnswer(object({ title: text }), object({ title: nullable(text) })),
      ', 200 title: it is null now, it was string',
    )
    breaksWith(
      compareAnswer(object({ title: text }), object({ title: {} })),
      ', 200 title: it is any value now, it was string',
    )
    breaksWith(
      compareAnswer(
        { type: 'object', additionalProperties: text },
        { type: 'object', additionalProperties: { type: 'number' } },
      ),
      ', 200 *: it is number now, it was string',
    )
    breaksWith(
      compareAnswer(object({ at: { ...text, format: 'date-time' } }), object({ at: text })),
      ', 200 at: it is string now, it was string (date-time)',
    )
  })

  it('may promise more than before', () => {
    breaksWith(compareAnswer(object({ title: nullable(text) }), object({ title: text })))
    breaksWith(
      compareAnswer(object({ count: { type: 'number' } }), object({ count: { type: 'integer' } })),
    )
    breaksWith(compareAnswer(object({ title: text }, []), object({ title: text })))
    breaksWith(compareAnswer({}, object({ title: text })))
    breaksWith(
      compareAnswer({ type: ['string', 'null'] }, { anyOf: [{ type: 'null' }, { const: 'a' }] }),
    )
  })

  it('names a new value of a list without failing', () => {
    assert.deepEqual(
      compareAnswer(
        object({ status: { type: 'string', enum: ['pass', 'fail'] } }),
        object({ status: { type: 'string', enum: ['pass', 'fail', 'flaky'] } }),
      ),
      { breaks: [], notes: ['POST /v1/run, 200 status: it can be "flaky" now'] },
    )
    breaksWith(
      compareAnswer(object({ status: { enum: ['pass'] } }), object({ status: text })),
      ', 200 status: it is string now, it was "pass"',
    )
  })

  it('compares each kind of an answer with the same kind', () => {
    const answer = (...fields) => ({
      oneOf: [
        object({
          found: { const: true },
          ...Object.fromEntries(fields.map((name) => [name, text])),
        }),
        object({ found: { const: false }, reason: text }),
      ],
    })

    breaksWith(compareAnswer(answer('run'), answer('run', 'markdown')))
    breaksWith(
      compareAnswer(answer('run', 'markdown'), answer('run')),
      ', 200 markdown: it is gone',
    )
  })

  it('reads what a reference leads to, one that leads to itself too', () => {
    const tree = (name) => ({
      Node: object({
        [name]: text,
        children: { type: 'array', items: { $ref: '#/components/schemas/Node' } },
      }),
    })
    const node = { $ref: '#/components/schemas/Node' }

    breaksWith(compareAnswer(node, node, tree('id')))
    breaksWith(compareAnswer(node, node, tree('id'), tree('key')), ', 200 id: it is gone')
  })

  it('keeps its statuses and its content types', () => {
    const both = { responses: { 200: json(text), 404: json(text) } }
    breaksWith(
      compare(both, { responses: { 200: { content: { 'text/csv': {} } }, 500: json(text) } }),
      ', 200: application/json is gone',
      ', 404: this status is gone',
    )
  })
})

describe('a request that a client sends', () => {
  it('may gain an optional field, and take more than before', () => {
    breaksWith(
      compareBody(
        object({ key: { ...text, minLength: 8, maxLength: 20 }, kind: { enum: ['a'] } }),
        object(
          {
            key: { ...text, minLength: 1, maxLength: 200 },
            kind: { enum: ['a', 'b'] },
            note: text,
          },
          ['key'],
        ),
      ),
    )
    breaksWith(compareBody(object({ key: text }), object({ key: { ...text, minLength: 0 } })))
  })

  it('may not need more, nor take less', () => {
    breaksWith(
      compareBody(object({ key: text }, []), object({ key: text, note: text })),
      ', body key: it is required now',
      ', body note: it is required now',
    )
    breaksWith(
      compareBody(object({ key: text, note: text }), object({ key: text })),
      ', body note: it is not taken any more',
    )
    breaksWith(
      compareBody(object({ kind: { enum: ['a', 'b', 'c'] } }), object({ kind: { enum: ['a'] } })),
      ', body kind: "b" and "c" is not taken any more',
    )
    breaksWith(
      compareBody(object({ title: nullable(text) }), object({ title: text })),
      ', body title: it is string now, it was null',
    )
  })

  it('may not get tighter limits', () => {
    breaksWith(
      compareBody(
        object({ key: { ...text, maxLength: 200 }, count: { type: 'integer' } }),
        object({
          key: { ...text, maxLength: 20, minLength: 8, pattern: '^a' },
          count: { type: 'integer', minimum: 1 },
        }),
      ),
      ', body key: minLength is 8 now, it was not limited',
      ', body key: maxLength is 20 now, it was 200',
      ', body key: it has to match ^a now',
      ', body count: minimum is 1 now, it was not limited',
    )
  })

  it('may not start to refuse fields that are not described', () => {
    breaksWith(
      compareBody(object({ key: text }), { ...object({ key: text }), additionalProperties: false }),
      ', body: a field that is not described is refused now',
    )
  })

  it('may leave out a new parameter, but keeps the old ones', () => {
    const parameter = (name, overrides) => ({ name, in: 'query', schema: text, ...overrides })

    breaksWith(compare({ parameters: [] }, { parameters: [parameter('limit')] }))
    breaksWith(
      compare(
        { parameters: [parameter('limit'), parameter('since')] },
        {
          parameters: [
            parameter('since', { schema: { type: 'integer' } }),
            parameter('branch', { required: true }),
          ],
        },
      ),
      ', query parameter limit: it is not taken any more',
      ', query parameter since: it is integer now, it was string',
      ', query parameter branch: it is required now',
    )
  })

  it('may not suddenly need a body', () => {
    const body = { requestBody: { required: true, ...json(text) } }

    breaksWith(compare({}, body), ', body: it is required now')
    breaksWith(compare(body, {}), ', body: it is not taken any more')
  })
})

describe('an endpoint', () => {
  it('may be new, and may not go away', () => {
    const one = documentOf()
    const two = { ...one, paths: { ...one.paths, '/v1/new': { get: operation() } } }

    assert.deepEqual(compareDocuments(one, two).breaks, [])
    assert.deepEqual(compareDocuments(two, one).breaks, ['GET /v1/new: this endpoint is gone'])
  })

  it('keeps the name that a generated client calls it by', () => {
    breaksWith(
      compare({}, { operationId: 'readRun' }),
      ', operationId: it is readRun now, it was getRun',
    )
    breaksWith(compare({ operationId: undefined }, {}))
  })

  it('goes on taking the tokens it took', () => {
    const needs = (scopes) => ({ description: `Needs a token carrying ${scopes} scope.` })
    const either = needs('the "ingest" or the "read"')

    breaksWith(compare(needs('the "read"'), either))
    breaksWith(
      compare(either, needs('the "read"')),
      ', token: the scope ingest is not enough any more',
    )
    breaksWith(
      compare(
        { description: 'Needs any project token, whatever its scopes.' },
        needs('the "read"'),
      ),
      ', token: it needs the scope read now',
    )
    breaksWith(compare({ security: [] }, needs('the "read"')), ', token: it is required now')
    breaksWith(compare(needs('the "read"'), { security: [] }))
  })
})

describe('the changes that are accepted', () => {
  const found = { breaks: ['a: it is gone', 'b: it is gone'], notes: [] }

  it('pass with their reason, and only for the release they name', () => {
    const accepted = { release: 'v1', changes: { 'a: it is gone': 'nobody could read it' } }

    assert.deepEqual(sortOut(found, { release: 'v1', accepted }), {
      breaks: ['b: it is gone'],
      notes: [],
      accepted: ['a: it is gone. Accepted: nobody could read it'],
      unused: [],
    })
    assert.deepEqual(sortOut(found, { release: 'v2', accepted }).breaks, found.breaks)
  })

  it('have to be real', () => {
    const accepted = { release: 'v1', changes: { 'c: it is gone': 'a typo' } }

    assert.deepEqual(sortOut(found, { release: 'v1', accepted }).unused, ['c: it is gone'])
    assert.deepEqual(sortOut(found, { release: 'v2', accepted }).unused, [])
  })
})

describe('the command', () => {
  const run = (before, after) => {
    const folder = mkdtempSync(join(tmpdir(), 'openapi-'))
    try {
      const files = [before, after].map((document, index) => {
        const file = join(folder, `${index}.json`)
        writeFileSync(file, JSON.stringify(document))
        return file
      })
      return spawnSync(process.execPath, [SCRIPT, 'v0', ...files], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_ACTIONS: 'true' },
      })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }

  it('fails with an annotation for each break', () => {
    const { status, stdout } = run(documentOf(), { paths: {} })

    assert.equal(status, 1)
    assert.match(stdout, /^::error::POST \/v1\/run: this endpoint is gone$/m)
  })

  it('passes when nothing breaks', () => {
    const { status, stdout } = run(documentOf(), documentOf())

    assert.equal(status, 0)
    assert.equal(stdout, 'A client that works with v0 goes on working.\n')
  })
})
