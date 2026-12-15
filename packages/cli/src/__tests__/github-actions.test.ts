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

let server: Server
let origin: string
let stored: string
let asked: string[]
let written: string[]

beforeEach(async () => {
  asked = []
  written = []
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const sha = url.searchParams.get('commitSha')
    response.setHeader('content-type', 'application/json')
    if (sha !== null) {
      asked.push(sha)
      const body =
        sha === stored ? { found: true, gate: verdict, markdown: '### run' } : { found: false }
      response.end(JSON.stringify(body))
      return
    }
    if (request.method !== 'GET') written.push(`${request.method} ${url.pathname}`)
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
    child.on('close', () => done(output))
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
})

describe('the gate', () => {
  it('posts its status on the head commit, where the pull request shows it', async () => {
    stored = MERGE

    await run(gate)

    expect(written).toContain(`POST /repos/acme/web/statuses/${HEAD}`)
  })
})
