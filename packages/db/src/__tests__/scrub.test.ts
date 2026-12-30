import { type JsonRecord, SPAN_ATTR } from '@flakemetry/contracts'
import { hashParams } from '@flakemetry/core'
import { describe, expect, it } from 'vitest'

import { scrubBatch, scrubResources, scrubStagedSpan } from '../scrub'

const TOKEN = ['gh', 'p_', 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8'].join('')
const PASSWORD = 'hunter2'
const THROWN = `{ message: 'login failed', token: '${TOKEN}' }`
const SCRUBBED = "{ message: 'login failed', token: '[REDACTED]' }"

const batchOf = (execution: Record<string, unknown>) => ({
  idempotencyKey: 'run-12345',
  resource: { branch: 'main' },
  executions: [{ filePath: 'a.spec.ts', suite: 'auth', title: 'logs in', ...execution }],
})

const scrubbedExecution = (execution: Record<string, unknown>): Record<string, unknown> =>
  scrubBatch(batchOf(execution)).executions[0]!

describe('scrubBatch', () => {
  it('takes a credential out of every free text of an execution', () => {
    const error = { type: THROWN, message: THROWN, stack: `Error: ${THROWN}\n    at a.ts:1:2` }
    const scrubbedError = {
      type: SCRUBBED,
      message: SCRUBBED,
      stack: `Error: ${SCRUBBED}\n    at a.ts:1:2`,
    }

    const scrubbed = scrubbedExecution({
      error,
      attributes: { header: `Bearer ${TOKEN}`, tags: ['slow', { note: `token=${PASSWORD}` }] },
      artifacts: [
        {
          name: `trace ${TOKEN}`,
          contentType: 'text/plain',
          path: `out/${TOKEN}/a.txt`,
          key: TOKEN,
        },
      ],
      spans: [
        {
          spanId: 'x0s0',
          name: `GET https://api.test/?access_token=${PASSWORD}`,
          attributes: { 'url.full': `https://bob:${PASSWORD}@api.test/`, status: 200 },
          error,
        },
      ],
    })

    expect(scrubbed).toEqual({
      filePath: 'a.spec.ts',
      suite: 'auth',
      title: 'logs in',
      error: scrubbedError,
      attributes: {
        header: 'Bearer [REDACTED_TOKEN]',
        tags: ['slow', { note: 'token=[REDACTED]' }],
      },
      artifacts: [
        {
          name: 'trace [REDACTED_TOKEN]',
          contentType: 'text/plain',
          path: 'out/[REDACTED_TOKEN]/a.txt',
          key: TOKEN,
        },
      ],
      spans: [
        {
          spanId: 'x0s0',
          name: 'GET https://api.test/?access_token=[REDACTED]',
          attributes: { 'url.full': 'https://[REDACTED]@api.test/', status: 200 },
          error: scrubbedError,
        },
      ],
    })
  })

  it('takes out whatever an attribute named after a secret holds', () => {
    const attributes = {
      password: 'correct horse',
      pin_token: 123456,
      'http.request.header.authorization': ['Digest abc'],
      'http.request.header.cookie': 'theme',
      clientSecret: { value: 'abc', isSet: true },
      apiKey: '',
      hasToken: false,
      token: null,
    }

    expect(scrubbedExecution({ attributes }).attributes).toEqual({
      password: '[REDACTED]',
      pin_token: '[REDACTED]',
      'http.request.header.authorization': ['[REDACTED]'],
      'http.request.header.cookie': '[REDACTED]',
      clientSecret: { value: '[REDACTED]', isSet: true },
      apiKey: '',
      hasToken: false,
      token: null,
    })
  })

  it('leaves ordinary telemetry as it is', () => {
    const execution = {
      params: { variant: 'chromium', key: 'Enter', size: 3 },
      error: { type: 'TimeoutError', message: 'Timeout 30000ms exceeded.', stack: null },
      attributes: { 'gen_ai.usage.input_tokens': 12, 'messaging.kafka.message.key': 'order-1' },
      artifacts: [{ name: 'screenshot', contentType: 'image/png', path: 'out/a.png' }],
      spans: [
        {
          spanId: 'x0s0',
          name: "Click getByRole('button', { name: 'Pay' })",
          attributes: {
            'url.full': 'https://api.test/v1/orders?page=2',
            'db.query.text': 'SELECT * FROM tokens WHERE id = $1',
            'messaging.rabbitmq.destination.routing_key': 'orders.created',
            'feature_flag.key': 'new-cart',
          },
        },
      ],
    }

    expect(scrubBatch(batchOf(execution))).toEqual(batchOf(execution))
  })

  it.each(['Error', 'TimeoutError', 'AssertionError', 'java.lang.AssertionError', 'InvalidToken'])(
    'keeps the type %s',
    (type) => {
      expect(scrubbedExecution({ error: { type, message: 'failed' } }).error).toEqual({
        type,
        message: 'failed',
      })
    },
  )

  it('keeps the title, the suite and the file path, which a test is known by', () => {
    const named = { filePath: `${TOKEN}.ts`, suite: `password=${PASSWORD}`, title: TOKEN }
    expect(scrubbedExecution(named)).toEqual(named)
  })

  it('keeps the hash of parameters it had to change, so a test stays the same one', () => {
    const admin: JsonRecord = { user: 'bob', password: PASSWORD }
    const guest: JsonRecord = { user: 'bob', password: 'letmein' }
    const [first, second] = [admin, guest].map((params) => scrubbedExecution({ params }).params)

    expect(first).toEqual({
      user: 'bob',
      password: '[REDACTED]',
      [SPAN_ATTR.paramsHash]: hashParams(admin),
    })
    expect(hashParams(first as JsonRecord)).toBe(hashParams(admin))
    expect(hashParams(second as JsonRecord)).toBe(hashParams(guest))
    expect(hashParams(first as JsonRecord)).not.toBe(hashParams(second as JsonRecord))
  })

  it('changes nothing the second time', () => {
    const once = scrubBatch(
      batchOf({
        params: { password: PASSWORD, headers: { cookie: `sid=${PASSWORD}` } },
        error: { type: THROWN, message: THROWN },
        spans: [{ name: THROWN, attributes: { authorization: `Bearer ${TOKEN}`, note: THROWN } }],
      }),
    )
    expect(scrubBatch(once)).toEqual(once)
  })
})

describe('scrubStagedSpan', () => {
  const text = (key: string, stringValue: string) => ({ key, value: { stringValue } })

  it('takes a credential out of the name, the attributes and the events of a span', () => {
    const staged = scrubStagedSpan({
      traceId: 't1',
      name: `GET /?token=${PASSWORD}`,
      attributes: [
        text('url.full', `https://bob:${PASSWORD}@api.test/`),
        text('db.password', 'correct horse'),
        { key: 'user.token', value: { intValue: '123456' } },
        { key: 'has.token', value: { boolValue: true } },
        text('empty.token', ''),
        {
          key: 'process.command_args',
          value: { arrayValue: { values: [{ stringValue: `--token=${PASSWORD}` }] } },
        },
        {
          key: 'headers',
          value: { kvlistValue: { values: [text('cookie', 'a'), text('accept', '*/*')] } },
        },
      ],
      events: [
        {
          name: 'exception',
          attributes: [text('exception.type', THROWN), text('exception.message', THROWN)],
        },
      ],
    })

    expect(staged).toEqual({
      traceId: 't1',
      name: 'GET /?token=[REDACTED]',
      attributes: [
        text('url.full', 'https://[REDACTED]@api.test/'),
        text('db.password', '[REDACTED]'),
        text('user.token', '[REDACTED]'),
        { key: 'has.token', value: { boolValue: true } },
        text('empty.token', ''),
        {
          key: 'process.command_args',
          value: { arrayValue: { values: [{ stringValue: '--token=[REDACTED]' }] } },
        },
        {
          key: 'headers',
          value: {
            kvlistValue: { values: [text('cookie', '[REDACTED]'), text('accept', '*/*')] },
          },
        },
      ],
      events: [
        {
          name: 'exception',
          attributes: [text('exception.type', SCRUBBED), text('exception.message', SCRUBBED)],
        },
      ],
    })
  })

  it('keeps what a test is known by, and cleans its parameters and files inside their JSON', () => {
    const params = { user: 'bob', password: PASSWORD }
    const artifact = {
      name: `trace ${TOKEN}`,
      contentType: 'text/plain',
      path: 'a.txt',
      key: TOKEN,
    }
    const known = [
      text(SPAN_ATTR.title, `password=${PASSWORD}`),
      text(SPAN_ATTR.suite, TOKEN),
      text(SPAN_ATTR.filePath, `${TOKEN}.ts`),
    ]

    const staged = scrubStagedSpan({
      name: 'test.case',
      attributes: [
        ...known,
        text(SPAN_ATTR.params, JSON.stringify(params)),
        text(SPAN_ATTR.artifacts, JSON.stringify([artifact])),
      ],
    })

    const [stagedParams, stagedArtifacts] = staged.attributes.slice(known.length)
    expect(staged.attributes.slice(0, known.length)).toEqual(known)
    expect(JSON.parse(stagedParams!.value.stringValue)).toEqual({
      user: 'bob',
      password: '[REDACTED]',
      [SPAN_ATTR.paramsHash]: hashParams(params),
    })
    expect(JSON.parse(stagedArtifacts!.value.stringValue)).toEqual([
      { ...artifact, name: 'trace [REDACTED_TOKEN]' },
    ])
  })
})

describe('scrubResources', () => {
  it('cleans what a resource says of its process and keeps what a run is known by', () => {
    const text = (key: string, stringValue: string) => ({ key, value: { stringValue } })
    const known = [
      text('vcs.branch', 'fix/token=expired'),
      text('flakemetry.idempotency_key', 'run-token=1'),
    ]

    expect(
      scrubResources({
        r1: [...known, text('process.command_line', `node a.js --password ${PASSWORD}`)],
      }),
    ).toEqual({
      r1: [...known, text('process.command_line', 'node a.js --password [REDACTED]')],
    })
  })
})
