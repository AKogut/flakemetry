import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'

const ACTION = resolve(import.meta.dirname, '../../.github/actions/flakemetry/upload.mjs')

describe('the files the upload action sends', () => {
  const stored = []
  let root
  let server
  let endpoint

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'flakemetry-action-'))
    server = createServer(async (request, response) => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = Buffer.concat(chunks).toString()
      if (request.method === 'PUT') {
        stored.push(body)
        response.end()
        return
      }
      if (request.url !== '/v1/artifacts/presign') {
        response.end(JSON.stringify({ receiptId: 'r-1', acceptedExecutions: 1 }))
        return
      }
      const items = JSON.parse(body).artifacts.map(({ executionIndex, name }) => ({
        executionIndex,
        name,
        key: name,
        uploadUrl: `${endpoint}/bucket`,
      }))
      response.end(JSON.stringify({ items }))
    })
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
    endpoint = `http://127.0.0.1:${server.address().port}`
  })

  after(() => {
    server.close()
    rmSync(root, { recursive: true, force: true })
  })

  beforeEach(() => stored.splice(0))

  const upload = async (workspace, paths) => {
    const executions = paths.map((path) => ({
      artifacts: [{ name: path, contentType: 'text/plain', path }],
    }))
    writeFileSync(
      join(workspace, 'flakemetry-results.json'),
      JSON.stringify({ idempotencyKey: 'run-000001', executions }),
    )
    const child = spawn(process.execPath, [ACTION], {
      cwd: workspace,
      env: { FLAKEMETRY_ENDPOINT: endpoint, FLAKEMETRY_TOKEN: 'fmk_x' },
    })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    await new Promise((done) => child.on('close', done))
    return output
  }

  const workspaceWith = (name, paths) => {
    const workspace = join(root, name)
    for (const path of paths) {
      mkdirSync(join(workspace, dirname(path)), { recursive: true })
      writeFileSync(join(workspace, path), path)
    }
    return workspace
  }

  it('come from any plain folder and from the folders runners write to', async () => {
    const paths = [
      'shot.png',
      'test-results/login/shot.png',
      'dist/.playwright/apps/shop-e2e/test-output/login/trace.zip',
      'packages/shop/.vitest/attachments/shot.png',
      '.vitest-attachments/shot.png',
    ]

    const output = await upload(workspaceWith('plain', paths), paths)

    assert.deepEqual(stored.toSorted(), paths.toSorted())
    assert.match(output, /uploaded 5 artifact\(s\)/)
  })

  it('come from a workspace that is itself in a hidden folder', async () => {
    await upload(workspaceWith('.cache/checkout', ['shot.png']), ['shot.png'])

    assert.deepEqual(stored, ['shot.png'])
  })

  it('are never hidden and never in another hidden folder', async () => {
    const paths = [
      '.hidden',
      'test-results/.hidden',
      '.git/HEAD',
      '.tool/state.txt',
      'e2e/.auth/state.json',
      '.playwright/.auth/state.json',
      '.playwright/.hidden',
      '.playwright-other/shot.png',
      '.vitest',
    ]
    const workspace = workspaceWith('hidden', paths)
    symlinkSync(join(workspace, '.tool'), join(workspace, 'link'))

    const output = await upload(workspace, [...paths, 'link/state.txt'])

    assert.deepEqual(stored, [])
    assert.match(output, /10 artifact\(s\) not sent, missing, hidden, outside the workspace/)
  })
})
