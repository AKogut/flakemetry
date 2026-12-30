import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const action = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../.github/actions/flakemetry/upload.mjs',
)

const SIGNATURE_REFUSED = `<?xml version="1.0" encoding="UTF-8"?>
<Error><Code>SignatureDoesNotMatch</Code><Message>The signature we calculated does not match.
Check your key.</Message><StringToSign>private</StringToSign></Error>`

const FASTER_CLOCK = `data:text/javascript,${encodeURIComponent(`
const { timeout } = AbortSignal
AbortSignal.timeout = (ms) => timeout.call(AbortSignal, ms / 100)
`)}`

interface PresignRequest {
  artifacts: { executionIndex: number; name: string }[]
}

let server: Server
let origin: string
let workspace: string
let receipt: string
let silentOn: RegExp | null
let loginPage: boolean

beforeEach(async () => {
  receipt = 'r-1'
  silentOn = null
  loginPage = false
  workspace = mkdtempSync(join(tmpdir(), 'flakemetry-upload-'))
  for (const name of ['kept', 'refused', 'refused-too']) {
    writeFileSync(join(workspace, `${name}.png`), name)
  }
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      if (silentOn?.test(request.url ?? '')) return
      if (request.method === 'PUT') {
        response.statusCode = request.url?.includes('refused') ? 403 : 200
        response.end(response.statusCode === 403 ? SIGNATURE_REFUSED : '')
        return
      }
      if (loginPage) {
        response.end('<!doctype html><title>Sign in</title>')
        return
      }
      if (request.url !== '/v1/artifacts/presign') {
        response.end(JSON.stringify({ receiptId: receipt, acceptedExecutions: 1 }))
        return
      }
      const { artifacts } = JSON.parse(Buffer.concat(chunks).toString()) as PresignRequest
      const items = artifacts.map(({ executionIndex, name }) => ({
        executionIndex,
        name,
        key: name,
        uploadUrl: `${origin}/bucket/${name}`,
      }))
      response.end(JSON.stringify({ items }))
    })
  })
  await new Promise<void>((ready) => {
    server.listen(0, '127.0.0.1', ready)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise((closed) => {
    server.close(closed)
  })
})

const upload = (
  results: string,
  endpoint = origin,
  options: readonly string[] = [],
): Promise<string> => {
  writeFileSync(join(workspace, 'flakemetry-results.json'), results)
  const child = spawn(process.execPath, [...options, action], {
    cwd: workspace,
    env: { FLAKEMETRY_ENDPOINT: endpoint, FLAKEMETRY_TOKEN: 'fmk_x' },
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

const resultsWith = (...names: string[]): string =>
  JSON.stringify({
    idempotencyKey: 'run-000001',
    executions: [
      {
        artifacts: names.map((name) => ({
          name,
          contentType: 'image/png',
          path: `${name}.png`,
        })),
      },
    ],
  })

describe('the upload action', () => {
  it('says why the storage refused a file, and counts it apart from the missing ones', async () => {
    const output = await upload(resultsWith('kept', 'refused', 'refused-too', 'gone'))

    expect(output.split('\n')).toEqual([
      'flakemetry: uploaded 1 artifact(s)',
      'flakemetry: 2 artifact(s) refused by the storage, which answered 403: SignatureDoesNotMatch: The signature we calculated does not match. Check your key.',
      'flakemetry: 1 artifact(s) not sent, missing, hidden, outside the workspace or over 50 MB',
      'flakemetry: uploaded 1 execution(s) (receipt r-1)',
      '',
    ])
  })

  it('does not call a run uploaded when a login page answered', async () => {
    loginPage = true

    expect(await upload(resultsWith())).toBe(
      'flakemetry: failed — the answer did not come from Flakemetry, check the endpoint\n',
    )
  })

  it('says why the server could not be reached, and keeps its address out of the log', async () => {
    const { port } = server.address() as AddressInfo
    await new Promise((closed) => {
      server.close(closed)
    })
    const output = await upload(resultsWith(), `http://localhost:${port}`)
    await new Promise<void>((ready) => {
      server.listen(0, '127.0.0.1', ready)
    })

    expect(output).toBe('flakemetry: failed — fetch failed: ECONNREFUSED\n')
  })

  it.each([
    {
      what: 'the server',
      path: /./,
      output: [
        'flakemetry: artifact upload skipped (no answer in time)',
        'flakemetry: failed — no answer in time',
        '',
      ],
    },
    {
      what: 'the storage',
      path: /^\/bucket/,
      output: [
        'flakemetry: artifact upload skipped (no answer in time)',
        'flakemetry: uploaded 1 execution(s) (receipt r-1)',
        '',
      ],
    },
  ])('does not hold the job when $what never answers', async ({ path, output }) => {
    silentOn = path

    const said = await upload(resultsWith('kept'), origin, ['--import', FASTER_CLOCK])

    expect(said.split('\n')).toEqual(output)
  })

  it.each([
    { what: 'the receipt', results: resultsWith(), id: 'r-1\n::error::x' },
    { what: 'a results file that is not JSON', results: '\n::error::x', id: 'r-1' },
  ])('keeps $what in one line of the log', async ({ results, id }) => {
    receipt = id

    const output = await upload(results)

    expect(output).toMatch(/^flakemetry: [^\r\n]*::error::x[^\r\n]*\n$/)
  })
})
