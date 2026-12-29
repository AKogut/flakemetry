import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  ALLOWED_ARTIFACT_CONTENT_TYPES,
  type ArtifactPresignRequest,
  artifactPresignRequestSchema,
  type ArtifactRef,
  type IngestRunBatch,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACT_NAME_LENGTH,
  MAX_ARTIFACTS_PER_PRESIGN,
  sanitizeObjectKeySegment,
} from '@flakemetry/contracts'
import { writeResultsFile } from '@flakemetry/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { describeUpload, runUpload } from '../commands/upload'

const action = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../.github/actions/flakemetry/upload.mjs',
)

const TOO_LONG = `${'long/'.repeat(MAX_ARTIFACT_NAME_LENGTH)}shot.png`

let server: Server
let endpoint: string
let workspace: string
let file: string
let presigned: ArtifactPresignRequest[]
let stored: Map<string, string>
let ingested: IngestRunBatch[]
let presignStatus: number
let full: string | null
let refuseRun: ((response: ServerResponse) => void) | null

const bodyOf = async (request: AsyncIterable<Buffer>): Promise<Buffer> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks)
}

beforeEach(async () => {
  presigned = []
  stored = new Map()
  ingested = []
  presignStatus = 200
  full = null
  refuseRun = null
  server = createServer((request, response) => {
    void bodyOf(request).then((body) => {
      response.setHeader('content-type', 'application/json')
      if (request.url === '/v1/artifacts/presign') {
        const asked = JSON.parse(body.toString()) as ArtifactPresignRequest
        presigned.push(asked)
        response.statusCode = artifactPresignRequestSchema.safeParse(asked).success
          ? presignStatus
          : 400
        const items = asked.artifacts.map(({ executionIndex, name }) => {
          const key = `${executionIndex}/${sanitizeObjectKeySegment(name)}`
          return { executionIndex, name, key, uploadUrl: `${endpoint}/bucket/${key}` }
        })
        response.end(JSON.stringify({ items }))
        return
      }
      if (request.method === 'PUT') {
        if (full && request.url?.endsWith(full)) {
          response.statusCode = 507
          response.end('<Error><Code>XMinioStorageFull</Code></Error>')
          return
        }
        stored.set((request.url ?? '').replace('/bucket/', ''), body.toString())
        response.end()
        return
      }
      if (refuseRun) return refuseRun(response)
      const batch = JSON.parse(body.toString()) as IngestRunBatch
      ingested.push(batch)
      response.statusCode = 202
      response.end(
        JSON.stringify({ receiptId: 'r-1', acceptedExecutions: batch.executions.length }),
      )
    })
  })
  await new Promise<void>((ready) => {
    server.listen(0, '127.0.0.1', ready)
  })
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'flakemetry-upload-')))
  writeFileSync(join(outside, 'outside.txt'), 'not an artifact')
  workspace = join(outside, 'workspace')
  file = join(workspace, 'flakemetry-results.json')
  mkdirSync(join(workspace, '.git'), { recursive: true })
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise((closed) => {
    server.close(closed)
  })
})

const put = (path: string, contents: string | Buffer): void => {
  const target = join(workspace, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, contents)
}

const ref = (path: string, overrides: Partial<ArtifactRef> = {}): ArtifactRef => ({
  name: 'screenshot',
  contentType: 'image/png',
  path,
  ...overrides,
})

const record = (artifacts: ArtifactRef[][]): void =>
  writeResultsFile(
    file,
    {
      contractVersion: '0.1.0',
      idempotencyKey: 'run-000001',
      resource: { ciProvider: 'local', commitSha: 'abc1234', branch: 'main', trigger: 'push' },
      run: { status: 'failed', startedAt: '2026-12-16T10:00:00.000Z' },
      executions: artifacts.map((refs, index) => ({
        filePath: 'login.spec.ts',
        suite: 'auth',
        title: `test ${index}`,
        status: 'fail' as const,
        attempt: 1,
        startedAt: '2026-12-16T10:00:01.000Z',
        durationMs: 10,
        artifacts: refs,
      })),
    } as unknown as IngestRunBatch,
    join(workspace, 'e2e'),
  )

const withCli = async (token = 'fmk_x'): Promise<string> =>
  describeUpload(await runUpload({ file, endpoint, token, cwd: workspace }))

const withAction = (token = 'fmk_x'): Promise<string> =>
  new Promise((done, failed) => {
    const child = spawn(process.execPath, [action], {
      cwd: workspace,
      env: { FLAKEMETRY_ENDPOINT: endpoint, FLAKEMETRY_TOKEN: token },
    })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on('error', failed)
    child.on('close', () => done(output))
  })

const keysIngested = (): (string | null | undefined)[] =>
  ingested.flatMap((batch) =>
    batch.executions.flatMap((execution) => (execution.artifacts ?? []).map((item) => item.key)),
  )

const ingestedArtifacts = (): (ArtifactRef & { stored?: string })[] =>
  ingested.flatMap((batch) =>
    batch.executions.flatMap((execution) =>
      (execution.artifacts ?? []).map((item) => ({ ...item, stored: stored.get(item.key ?? '') })),
    ),
  )

describe.each([
  { name: 'flakemetry upload', send: withCli },
  { name: 'the GitHub Action', send: withAction },
])('artifacts named in a results file, sent by $name', ({ send }) => {
  it('finds them from the directory the reporter counted from', async () => {
    put('test-results/shot.png', 'pixels')
    record([[], [ref('../test-results/shot.png')]])

    const output = await send()

    expect(output).toContain('uploaded 1 artifact(s)')
    expect(output).toContain('uploaded 2 execution(s)')
    expect(Object.fromEntries(stored)).toEqual({ '1/screenshot': 'pixels' })
    expect(keysIngested()).toEqual(['1/screenshot'])
  })

  it('takes every type the API takes, and no other', async () => {
    const types = [...ALLOWED_ARTIFACT_CONTENT_TYPES, 'text/plain; charset=utf-8', 'text/markdown']
    put('e2e/any', 'x')
    record([types.map((contentType, index) => ref('any', { name: `a${index}`, contentType }))])

    await send()

    expect(presigned.flatMap((asked) => asked.artifacts.map((item) => item.contentType))).toEqual(
      types.slice(0, -1),
    )
  })

  it('asks for no more addresses at once than the API gives', async () => {
    put('e2e/shot.png', 'pixels')
    record(Array.from({ length: MAX_ARTIFACTS_PER_PRESIGN + 1 }, () => [ref('shot.png')]))

    const output = await send()

    expect(presigned.map((asked) => asked.artifacts.length)).toEqual([MAX_ARTIFACTS_PER_PRESIGN, 1])
    expect(output).toContain(`uploaded ${MAX_ARTIFACTS_PER_PRESIGN + 1} artifact(s)`)
  })

  it('leaves out a file over the limit and one that is gone, and sends the rest', async () => {
    put('e2e/shot.png', 'pixels')
    put('e2e/huge.webm', Buffer.alloc(MAX_ARTIFACT_BYTES + 1))
    record([
      [
        ref('huge.webm', { name: 'video', contentType: 'video/webm' }),
        ref('gone.png', { name: 'gone' }),
        ref('shot.png'),
      ],
    ])

    const output = await send()

    expect([...stored.keys()]).toEqual(['0/screenshot'])
    expect(output).toContain('2 artifact(s) not sent')
  })

  it('says that the storage refused a file, and does not call it missing', async () => {
    put('e2e/shot.png', 'pixels')
    put('e2e/video.webm', 'frames')
    full = 'video'
    record([[ref('shot.png'), ref('video.webm', { name: 'video', contentType: 'video/webm' })]])

    const output = await send()

    expect(output).toContain('uploaded 1 artifact(s)')
    expect(output).toMatch(/: 1 artifact\(s\) refused by the storage.* 507: XMinioStorageFull\n/)
    expect(output).not.toContain('not sent')
    expect(output).toContain('uploaded 1 execution(s)')
    expect(keysIngested()).toEqual(['0/screenshot', undefined])
  })

  it('sends nothing from outside the workspace, from .git, a hidden file or a hidden folder', async () => {
    put('.git/config', 'not an artifact')
    put('.hidden', 'not an artifact')
    put('.folder/notes.txt', 'not an artifact')
    symlinkSync(join(workspace, '.folder'), join(workspace, 'folder'))
    symlinkSync(join(workspace, '..', 'outside.txt'), join(workspace, 'link.txt'))
    const text = { contentType: 'text/plain' }
    record([
      [
        ref('../../outside.txt', { name: 'parent', ...text }),
        ref(join(workspace, '..', 'outside.txt'), { name: 'absolute', ...text }),
        ref('../link.txt', { name: 'link', ...text }),
        ref('../.git/config', { name: 'git', ...text }),
        ref('../.hidden', { name: 'hidden', ...text }),
        ref('../.folder/notes.txt', { name: 'in a hidden folder', ...text }),
        ref('../folder/notes.txt', { name: 'through a link', ...text }),
      ],
    ])

    const output = await send()

    expect(presigned).toEqual([])
    expect(output).toContain('7 artifact(s) not sent')
    expect(ingested).toHaveLength(1)
  })

  it.each(['.playwright', '.vitest', '.vitest-attachments'])(
    'sends what a test runner writes to %s',
    async (folder) => {
      put(`e2e/${folder}/pays/shot.png`, 'pixels')
      record([[ref(`${folder}/pays/shot.png`)]])

      expect(await send()).toContain('uploaded 1 artifact(s)')
      expect([...stored.keys()]).toEqual(['0/screenshot'])
    },
  )

  it.each([
    { what: 'two with the same name', names: ['shot.png', 'shot.png'] },
    { what: 'two whose names become one object', names: ['log file', 'log-file'] },
    {
      what: 'two with the same name in different requests',
      names: [
        ...Array.from({ length: MAX_ARTIFACTS_PER_PRESIGN - 1 }, (_, index) => `n${index}`),
        'screenshot',
        'screenshot',
      ],
    },
    {
      what: 'names that look like the ones it gives',
      names: ['shot.png', 'shot.png', 'shot-2.png', 'x'.repeat(130), `${'x'.repeat(130)}.png`],
    },
    {
      what: 'names over the limit of the API beside a short one',
      names: ['shot.png', TOO_LONG, `${TOO_LONG}!`, TOO_LONG],
    },
  ])('keeps the bytes of every attachment of a test: $what', async ({ names }) => {
    names.forEach((_, index) => put(`e2e/${index}.png`, `bytes of ${index}`))
    record([names.map((name, index) => ref(`${index}.png`, { name }))])

    const output = await send()

    expect(output).toContain(`uploaded ${names.length} artifact(s)`)
    expect(ingestedArtifacts().map((item) => item.stored)).toEqual(
      names.map((_, index) => `bytes of ${index}`),
    )
    expect(ingestedArtifacts().map((item) => item.name)).toEqual(names)
    expect(presigned[0]?.artifacts[0]?.name).toBe(names[0])
  })

  it('does not write over what the reporter has sent under the same name', async () => {
    put('e2e/first.png', 'first')
    put('e2e/second.png', 'second')
    stored.set('0/screenshot', 'first')
    record([[ref('first.png', { key: '0/screenshot' }), ref('second.png')]])

    await send()

    expect(ingestedArtifacts().map((item) => item.stored)).toEqual(['first', 'second'])
  })

  it('does not send again what the reporter has sent', async () => {
    put('e2e/shot.png', 'pixels')
    record([[ref('shot.png', { key: 'sent/by/reporter' })]])

    const output = await send()

    expect(presigned).toEqual([])
    expect(output).not.toContain('artifact')
    expect(keysIngested()).toEqual(['sent/by/reporter'])
  })

  it('sends the results when artifact storage is off', async () => {
    presignStatus = 501
    put('e2e/shot.png', 'pixels')
    record([[ref('shot.png')]])

    const output = await send()

    expect(output).toContain('artifact upload skipped (presign failed with status 501)')
    expect(output).toContain('uploaded 1 execution(s)')
  })
})

describe.each([
  {
    name: 'the CLI',
    refusal: async (token?: string) =>
      (await runUpload({ file, endpoint, token: token ?? 'fmk_x', cwd: workspace })).reason ?? '',
  },
  {
    name: 'the Action',
    refusal: async (token?: string) => {
      const output = await withAction(token)
      expect(output).toMatch(/^flakemetry: failed — [^\n]+\n$/)
      return output.slice('flakemetry: failed — '.length, -1)
    },
  },
])('a run that is refused, sent by $name', ({ refusal }) => {
  const answer = (status: number, body: string) => (response: ServerResponse) => {
    response.statusCode = status
    response.end(body)
  }

  beforeEach(() => record([[]]))

  it('is reported with the error and the first issue', async () => {
    const issue = { path: 'executions.0.durationMs', message: 'too\nlong' }
    refuseRun = answer(400, JSON.stringify({ error: 'invalid_payload', issues: [issue, issue] }))

    expect(await refusal()).toMatch(
      /400: invalid_payload: executions\.0\.durationMs: too long, and 1 more$/,
    )
  })

  it('is reported in a line of a fair length', async () => {
    refuseRun = answer(400, JSON.stringify({ error: 'x'.repeat(5000) }))

    expect((await refusal()).length).toBeLessThan(330)
  })

  it.each([
    '<html>\n413 Request Entity Too Large</html>',
    '',
    'null',
    '{"issues":[null],"error":7}',
  ])('is reported with the status when the answer is %j', async (body) => {
    refuseRun = answer(413, body)

    expect(await refusal()).toMatch(/(status|returned) 413$/)
  })

  it('does not wait for an answer that never ends', async () => {
    refuseRun = (response) => {
      response.writeHead(400)
      const timer = setInterval(() => response.write(' '), 20)
      response.on('close', () => clearInterval(timer))
    }

    expect(await refusal()).toMatch(/(status|returned) 400$/)
  })

  it('does not print the token the server repeats', async () => {
    refuseRun = answer(401, JSON.stringify({ message: 'no project for my-own-secret' }))

    expect(await refusal('my-own-secret')).toMatch(/401: no project for \*\*\*$/)
  })

  it('does not print a token that cannot be a header', async () => {
    const reason = await refusal('my-own\nsecret')

    expect(reason).toContain('***')
    expect(reason).not.toMatch(/my-own|secret/)
  })
})

it('the CLI and the Action ask for the same names', async () => {
  const names = [
    'a b',
    'a-b',
    'a.b.png ',
    'a.b.png',
    '截图.png',
    '.',
    'shot',
    'shot',
    'shot-2',
    'y'.repeat(400),
    TOO_LONG,
    TOO_LONG,
  ]
  put('e2e/shot.png', 'pixels')
  record([names.map((name) => ref('shot.png', { name }))])

  await withCli()
  await withAction()

  const [cli, githubAction] = presigned.map((asked) => asked.artifacts.map((item) => item.name))
  expect(githubAction).toEqual(cli)
  expect(new Set(cli?.map(sanitizeObjectKeySegment)).size).toBe(names.length)
})
