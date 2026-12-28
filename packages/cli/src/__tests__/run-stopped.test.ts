import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveRunContext, TestRunRecorder } from '@flakemetry/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const built = join(resolve(dirname(fileURLToPath(import.meta.url)), '../..'), 'dist/cli.js')
const canSendSignals = process.platform !== 'win32'

describe.skipIf(!existsSync(built) || !canSendSignals)('flakemetry run that is stopped', () => {
  let directory: string
  let server: Server
  let received: { executions: unknown[] }[]

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'flakemetry-stopped-'))
    received = []
    server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString()) as { executions: unknown[] })
        response.statusCode = 202
        response.end(
          JSON.stringify({ receiptId: 'r-1', acceptedExecutions: 1, deduplicated: false }),
        )
      })
    })
    await new Promise<void>((ready) => {
      server.listen(0, '127.0.0.1', ready)
    })
  })

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise((closed) => {
      server.close(closed)
    })
    rmSync(directory, { recursive: true, force: true })
  })

  const recordedRun = (): string => {
    const recorder = new TestRunRecorder(resolveRunContext({ FLAKEMETRY_COMMIT_SHA: 'abc1234' }))
    const startedAt = new Date()
    recorder.startRun(startedAt)
    recorder.record({
      filePath: 'a.test.ts',
      suite: 's',
      title: 't',
      status: 'pass',
      attempt: 1,
      startedAt,
      durationMs: 1,
    })
    recorder.finishRun('failed', startedAt)
    return JSON.stringify(recorder.toIngestBatch('stopped-run-1'))
  }

  const stopWith = async (signal: NodeJS.Signals, whenStopped: string) => {
    const ready = join(directory, 'ready')
    const script = join(directory, 'suite.cjs')
    writeFileSync(
      script,
      `const { writeFileSync } = require('node:fs')
process.on('${signal}', () => {
  ${whenStopped}
  process.exit(0)
})
setTimeout(() => process.exit(0), 15_000)
writeFileSync(${JSON.stringify(ready)}, '')`,
    )
    const { port } = server.address() as AddressInfo
    const target = ['--endpoint', `http://127.0.0.1:${port}`, '--token', 'fmk_x']
    const child = spawn(
      process.execPath,
      [built, 'run', ...target, '--', process.execPath, script],
      { cwd: directory, stdio: 'ignore' },
    )
    const exitCode = new Promise((done) => {
      child.on('close', done)
    })
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 10_000 })
    child.kill(signal)
    return exitCode
  }

  it.each([
    { signal: 'SIGTERM', code: 143 },
    { signal: 'SIGINT', code: 130 },
    { signal: 'SIGHUP', code: 129 },
  ] as const)('passes $signal on, uploads and exits with $code', async ({ signal, code }) => {
    const write = `writeFileSync(process.env.FLAKEMETRY_OUTPUT_FILE, ${JSON.stringify(recordedRun())})`

    expect(await stopWith(signal, write)).toBe(code)
    expect(received).toMatchObject([{ executions: [{ title: 't' }] }])
  })

  it('does not report a failed run when it was stopped before any results', async () => {
    expect(await stopWith('SIGTERM', '')).toBe(143)
    expect(received).toEqual([])
  })
})
