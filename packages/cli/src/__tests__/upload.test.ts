import { describe, expect, it, vi } from 'vitest'

import { describeUpload, runUpload } from '../commands/upload'

const validBatchJson = JSON.stringify({
  contractVersion: '0.1.0',
  idempotencyKey: 'run-000001',
  resource: { ciProvider: 'github_actions', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
  run: { status: 'failed', startedAt: '2026-07-16T10:00:00.000Z' },
  executions: [
    {
      filePath: 'e2e/login.spec.ts',
      suite: 'auth',
      title: 'logs in',
      status: 'fail',
      attempt: 1,
      startedAt: '2026-07-16T10:00:01.000Z',
      durationMs: 1800,
      error: { message: 'Timeout 30000ms exceeded' },
    },
  ],
})

const okFetch = (): typeof fetch =>
  vi.fn(async () => ({
    ok: true,
    status: 202,
    json: async () => ({ receiptId: 'receipt-1', acceptedExecutions: 1 }),
  })) as unknown as typeof fetch

const withFile = (contents: string) => ({
  readFile: () => contents,
  fileExists: () => true,
})

describe('describeUpload', () => {
  it('says plainly when the server stored nothing new', () => {
    const message = describeUpload({
      status: 'uploaded',
      receiptId: 'receipt-1',
      acceptedExecutions: 17,
      deduplicated: true,
    })
    expect(message).toContain('nothing new stored')
    expect(message).not.toContain('uploaded')
  })

  it('reports the execution count when the run was stored', () => {
    expect(
      describeUpload({ status: 'uploaded', receiptId: 'receipt-1', acceptedExecutions: 17 }),
    ).toContain('uploaded 17 execution(s)')
  })
})

describe('runUpload', () => {
  it('passes on that the server already had this run', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 202,
      json: async () => ({ receiptId: 'receipt-1', acceptedExecutions: 1, deduplicated: true }),
    })) as unknown as typeof fetch
    const outcome = await runUpload({
      file: 'r.json',
      endpoint: 'http://api',
      token: 'fmk_x',
      fetchImpl,
      ...withFile(validBatchJson),
    })
    expect(outcome.deduplicated).toBe(true)
  })

  it('skips when endpoint or token is missing', async () => {
    const outcome = await runUpload({
      file: 'r.json',
      endpoint: '',
      token: 'fmk_x',
      ...withFile(validBatchJson),
    })
    expect(outcome.status).toBe('skipped')
  })

  it('fails when the results file is absent', async () => {
    const outcome = await runUpload({
      file: 'missing.json',
      endpoint: 'http://api',
      token: 'fmk_x',
      fileExists: () => false,
      readFile: () => '',
    })
    expect(outcome.status).toBe('failed')
    expect(outcome.reason).toContain('not found')
  })

  it('fails on malformed JSON', async () => {
    const outcome = await runUpload({
      file: 'r.json',
      endpoint: 'http://api',
      token: 'fmk_x',
      ...withFile('{ not json'),
    })
    expect(outcome.status).toBe('failed')
    expect(outcome.reason).toContain('could not parse')
  })

  it('fails when the payload does not match the ingest schema', async () => {
    const outcome = await runUpload({
      file: 'r.json',
      endpoint: 'http://api',
      token: 'fmk_x',
      ...withFile(JSON.stringify({ contractVersion: '0.1.0' })),
    })
    expect(outcome.status).toBe('failed')
    expect(outcome.reason).toContain('invalid results file')
  })

  it('uploads a valid batch and returns the receipt', async () => {
    const fetchImpl = okFetch()
    const outcome = await runUpload({
      file: 'r.json',
      endpoint: 'http://api',
      token: 'fmk_secret',
      fetchImpl,
      ...withFile(validBatchJson),
    })
    expect(outcome).toMatchObject({
      status: 'uploaded',
      receiptId: 'receipt-1',
      acceptedExecutions: 1,
    })

    const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls as [
      string,
      { headers: Record<string, string> },
    ][]
    const call = calls[0]!
    expect(call[0]).toBe('http://api/v1/ingest')
    expect(call[1].headers.authorization).toBe('Bearer fmk_secret')
    expect(call[1].headers['idempotency-key']).toBe('run-000001')
  })

  it('reports a failed upload when the API rejects it', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401 })) as unknown as typeof fetch
    const outcome = await runUpload({
      file: 'r.json',
      endpoint: 'http://api',
      token: 'fmk_x',
      fetchImpl,
      ...withFile(validBatchJson),
    })
    expect(outcome.status).toBe('failed')
    expect(outcome.reason).toContain('401')
  })
})

describe('a results file with more executions than one batch takes', () => {
  const run = JSON.parse(validBatchJson) as { executions: object[] }
  const executions = Array.from({ length: 5400 }, (_, index) => ({
    ...run.executions[0],
    title: `test ${index}`,
  }))
  const large = withFile(JSON.stringify({ ...run, executions }))

  const serverRefusing = (refused: string | null) => {
    const sent: { idempotencyKey: string; executions: object[] }[] = []
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const batch = JSON.parse(String(init.body)) as (typeof sent)[number]
      if (batch.idempotencyKey === refused) return new Response('{}', { status: 503 })
      sent.push(batch)
      const ack = { receiptId: batch.idempotencyKey, acceptedExecutions: batch.executions.length }
      return new Response(JSON.stringify(ack), { status: 202 })
    }) as unknown as typeof fetch
    return { sent, fetchImpl }
  }

  it('is sent in parts and counted as one upload', async () => {
    const { sent, fetchImpl } = serverRefusing(null)

    const outcome = await runUpload({
      file: 'r.json',
      endpoint: 'http://api',
      token: 'fmk_x',
      fetchImpl,
      ...large,
    })

    expect(outcome).toMatchObject({
      status: 'uploaded',
      acceptedExecutions: 5400,
      deduplicated: false,
    })
    expect(sent.map(({ idempotencyKey }) => idempotencyKey)).toEqual([
      'run-000001-part1',
      'run-000001-part2',
    ])
  })

  it('says which share of it was refused', async () => {
    const { sent, fetchImpl } = serverRefusing('run-000001-part1')

    const outcome = await runUpload({
      file: 'r.json',
      endpoint: 'http://api',
      token: 'fmk_x',
      fetchImpl,
      ...large,
    })

    expect(outcome).toMatchObject({
      status: 'failed',
      reason: '1 of 2 parts not sent: status 503',
    })
    expect(sent).toHaveLength(1)
  })
})
