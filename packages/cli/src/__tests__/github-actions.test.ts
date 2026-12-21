import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const actions = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.github/actions')
const gate = join(actions, 'flakemetry-gate/gate.mjs')
const comment = join(actions, 'flakemetry-pr-comment/comment.mjs')

const HEAD = 'a'.repeat(40)
const MERGE = 'b'.repeat(40)
const NAMED = 'c'.repeat(40)

const verdict = { verdict: 'pass', newFailures: 0, knownFlakes: 0, tests: [] }

interface Progress {
  complete: boolean
  waiting: boolean
  reason: string | null
}

const MISSING: Progress = {
  complete: false,
  waiting: true,
  reason: 'shard 2 of 2 has not arrived',
}
const COMPLETE: Progress = { complete: true, waiting: false, reason: null }

let server: Server
let origin: string
let stored: string
let asked: string[]
let written: string[]
let bodies: string[]
let stages: Progress[]
let exitCode: number | null

beforeEach(async () => {
  asked = []
  written = []
  bodies = []
  stages = []
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const sha = url.searchParams.get('commitSha')
    response.setHeader('content-type', 'application/json')
    if (sha !== null) {
      asked.push(sha)
      const progress = stages.length > 1 ? stages.shift() : stages[0]
      const body =
        sha === stored
          ? {
              found: true,
              gate: { ...verdict, progress },
              summary: { progress },
              markdown: '### run',
            }
          : { found: false, progress }
      response.end(JSON.stringify(body))
      return
    }
    if (request.method !== 'GET') {
      written.push(`${request.method} ${url.pathname}`)
      request.on('data', (chunk: Buffer) => bodies.push(chunk.toString()))
    }
    response.end('[]')
  })
  await new Promise<void>((ready) => {
    server.listen(0, '127.0.0.1', ready)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise((closed) => {
    server.close(closed)
  })
})

const run = (script: string, overrides: Record<string, string> = {}): Promise<string> => {
  const eventPath = join(mkdtempSync(join(tmpdir(), 'flakemetry-action-')), 'event.json')
  writeFileSync(
    eventPath,
    JSON.stringify({ pull_request: { number: 7, head: { sha: HEAD }, base: { ref: 'main' } } }),
  )
  const child = spawn(process.execPath, [script], {
    env: {
      FLAKEMETRY_ENDPOINT: origin,
      FLAKEMETRY_TOKEN: 'token',
      FLAKEMETRY_RETRIES: '1',
      GITHUB_API_URL: origin,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: 'acme/web',
      GITHUB_SHA: MERGE,
      GITHUB_TOKEN: 'token',
      ...overrides,
    },
  })
  return new Promise((done, failed) => {
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on('error', failed)
    child.on('close', (code) => {
      exitCode = code
      done(output)
    })
  })
}

describe.each([
  { name: 'the gate', script: gate, success: 'passed' },
  { name: 'the comment', script: comment, success: 'posted' },
])('$name on a pull request', ({ script, success }) => {
  it('finds the run the reporter stored under the merge commit', async () => {
    stored = MERGE

    expect(await run(script)).toContain(success)
    expect(asked).toEqual([MERGE])
    expect(written).toContain('POST /repos/acme/web/issues/7/comments')
  })

  it('falls back to a run stored under the head commit', async () => {
    stored = HEAD

    expect(await run(script)).toContain(success)
    expect(asked).toEqual([MERGE, HEAD])
  })

  it('asks only for the commit it was told', async () => {
    stored = MERGE

    expect(await run(script, { FLAKEMETRY_COMMIT_SHA: NAMED })).toContain('skipped')
    expect(asked).toEqual([NAMED])
  })

  it('never takes the base commit of pull_request_target for the run', async () => {
    stored = MERGE

    expect(await run(script, { GITHUB_EVENT_NAME: 'pull_request_target' })).toContain('skipped')
    expect(asked).toEqual([HEAD])
  })

  it(
    'waits for the rest of the commit and stops when it has come',
    { timeout: 20_000 },
    async () => {
      stored = MERGE
      stages = [MISSING, COMPLETE]

      const output = await run(script, { FLAKEMETRY_RETRIES: '5' })

      expect(asked).toEqual([MERGE, MERGE])
      expect(output).toContain(success)
      expect(output).not.toContain('incomplete')
    },
  )

  it('says what is missing when it stops waiting', async () => {
    stored = MERGE
    stages = [MISSING]

    const output = await run(script)

    expect(asked).toEqual([MERGE])
    expect(output).toContain('shard 2 of 2 has not arrived')
    expect(written).toContain('POST /repos/acme/web/issues/7/comments')
  })

  it('says what is in the queue when there is no run yet', async () => {
    stored = NAMED
    stages = [{ ...MISSING, reason: '1 batch is still in the queue' }]

    expect(await run(script)).toMatch(/skipped — no processed run found.*1 batch is still/)
  })
})

describe('the gate', () => {
  it.each([
    { failOnGate: 'true', code: 1 },
    { failOnGate: 'false', code: 0 },
  ])(
    'refuses a strictness it does not know, and exits $code with fail-on-gate $failOnGate',
    async ({ failOnGate, code }) => {
      stored = MERGE

      const output = await run(gate, {
        FLAKEMETRY_STRICTNESS: 'Any',
        FLAKEMETRY_FAIL_ON_GATE: failOnGate,
      })

      expect(output).toContain('::error title=Flakemetry — nothing was gated::')
      expect(output).toContain('strictness must be off, new or any, not "Any"')
      expect(output).not.toContain('passed')
      expect(exitCode).toBe(code)
      expect(asked).toEqual([])
      expect(written).toEqual([])
    },
  )

  it('posts its status on the head commit, where the pull request shows it', async () => {
    stored = MERGE

    await run(gate)

    expect(written).toContain(`POST /repos/acme/web/statuses/${HEAD}`)
  })

  it.each([
    { name: 'pending while results are still to come', progress: MISSING, state: 'pending' },
    {
      name: 'success when the rest can no longer come',
      progress: { complete: false, waiting: false, reason: '1 batch could not be processed' },
      state: 'success',
    },
    { name: 'success when everything has come', progress: COMPLETE, state: 'success' },
  ])('sets the status to $name', async ({ progress, state }) => {
    stored = MERGE
    stages = [progress]

    const output = await run(gate)

    const status = bodies.map((body) => JSON.parse(body) as Record<string, string>).at(-1)
    expect(status?.state).toBe(state)
    expect(status?.description).toContain(progress.reason ?? 'no new failures')
    expect(output.includes('passed')).toBe(progress.complete)
  })

  it('keeps the description of the status within the limit of GitHub', async () => {
    stored = MERGE
    stages = [{ ...MISSING, reason: 'shard '.repeat(100) }]

    await run(gate)

    const status = bodies.map((body) => JSON.parse(body) as Record<string, string>).at(-1)
    expect(status?.description).toHaveLength(140)
  })
})
