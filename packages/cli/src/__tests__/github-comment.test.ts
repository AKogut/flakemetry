import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const actions = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.github/actions')

const COMMENT = {
  name: 'the comment',
  script: 'flakemetry-pr-comment/comment.mjs',
  marker: '<!-- flakemetry:pr-comment -->',
}
const GATE = {
  name: 'the gate',
  script: 'flakemetry-gate/gate.mjs',
  marker: '<!-- flakemetry:pr-gate -->',
}

const BOT = 'github-actions[bot]'
const NOT_ACCESSIBLE = {
  message: 'Resource not accessible by integration',
  documentation_url: 'https://docs.github.com/rest/issues/comments',
  status: '403',
}

interface Comment {
  id: number
  body: string
  user: { login: string }
}

interface Answer {
  status: number
  body?: unknown
  headers?: Record<string, string>
}

type Refusal = Answer | 'hangs up' | 'stays silent'

interface Request {
  method: string
  path: string
  page: number
  id: number
}

let server: Server
let origin: string
let comments: Comment[]
let requests: Request[]
let viewer: string | null
let refuse: (request: Request, attempt: number) => Refusal | undefined
let run: Record<string, unknown>
let flakemetry: Refusal | undefined

const isWrite = ({ method, path }: Request) => method !== 'GET' && path !== '/api/graphql'
const isList = ({ method, path }: Request) => method === 'GET' && path.endsWith('/comments')
const isPost = ({ method, path }: Request) => method === 'POST' && path.endsWith('/comments')
const isPatch = ({ method }: Request) => method === 'PATCH'
const isStatus = ({ path }: Request) => path.includes('/statuses/')
const isAskedForRun = ({ path }: Request) => path.startsWith('/v1/runs/')

const writes = () => requests.filter((request) => isWrite(request) && !isStatus(request))
const sticky = (marker: string) => comments.filter(({ body }) => body.startsWith(marker))

const says = (login: string, body: string): Comment => ({
  id: comments.length + 1,
  body,
  user: { login },
})

const talk = (count: number): void => {
  for (let index = 0; index < count; index += 1) comments.push(says('octocat', `remark ${index}`))
}

const answerAsGitHub = (request: Request, url: URL, sent: { body?: string }): Answer => {
  if (request.path === '/api/graphql') {
    return viewer === null
      ? { status: 404 }
      : { status: 200, body: { data: { viewer: { login: viewer } } } }
  }
  if (isStatus(request)) return { status: 201, body: {} }
  if (isPatch(request)) {
    const comment = comments.find(({ id }) => id === request.id)
    if (!comment) return { status: 404, body: { message: 'Not Found' } }
    comment.body = sent.body ?? ''
    return { status: 200, body: comment }
  }
  if (isPost(request)) {
    comments.push(says(viewer ?? BOT, sent.body ?? ''))
    return { status: 201, body: comments.at(-1) }
  }
  const size = Number(url.searchParams.get('per_page') ?? 30)
  const next = `${origin}${request.path}?per_page=${size}&page=${request.page + 1}`
  const first = `${origin}${request.path}?per_page=${size}&page=1`
  const links = [
    ...(request.page > 1 ? [`<${first}>; rel="first"`] : []),
    ...(request.page * size < comments.length ? [`<${next}>; rel="next"`] : []),
  ]
  return {
    status: 200,
    body: comments.slice((request.page - 1) * size, request.page * size),
    headers: links.length > 0 ? { link: links.join(', ') } : {},
  }
}

beforeEach(async () => {
  comments = []
  requests = []
  viewer = BOT
  refuse = () => undefined
  flakemetry = undefined
  run = {
    found: true,
    gate: { verdict: 'pass', newFailures: 0, knownFlakes: 0, tests: [] },
    summary: {},
  }
  server = createServer((incoming, response) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      const url = new URL(incoming.url ?? '/', origin)
      const request = {
        method: incoming.method ?? 'GET',
        path: url.pathname,
        page: Number(url.searchParams.get('page') ?? 1),
        id: Number(url.pathname.split('/').at(-1)),
      }
      requests.push(request)
      const attempt = requests.filter(
        ({ method, path, page }) =>
          method === request.method && path === request.path && page === request.page,
      ).length
      const marker = request.path.endsWith('gate') ? GATE.marker : COMMENT.marker
      const markdown = `${marker}\n\nrun ${attempt} of ${requests.length}`
      const answer = isAskedForRun(request)
        ? (flakemetry ?? { status: 200, body: { ...run, markdown } })
        : (refuse(request, attempt) ??
          answerAsGitHub(
            request,
            url,
            JSON.parse(Buffer.concat(chunks).toString() || '{}') as { body?: string },
          ))
      if (answer === 'stays silent') return
      if (answer === 'hangs up') {
        incoming.socket.destroy()
        return
      }
      response.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers })
      response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body))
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

const start = (
  script: string,
  { folder = actions, ...env }: Record<string, string> = {},
): Promise<{ output: string; code: number | null }> => {
  const eventPath = join(mkdtempSync(join(tmpdir(), 'flakemetry-comment-')), 'event.json')
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: { number: 7, head: { sha: 'a'.repeat(40) }, base: { ref: 'main' } },
    }),
  )
  const child = spawn(process.execPath, [join(folder, script)], {
    env: {
      FLAKEMETRY_ENDPOINT: origin,
      FLAKEMETRY_TOKEN: 'fmk_secret',
      FLAKEMETRY_RETRIES: '1',
      GITHUB_API_URL: origin,
      GITHUB_GRAPHQL_URL: `${origin}/api/graphql`,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: 'acme/web',
      GITHUB_SHA: 'b'.repeat(40),
      GITHUB_TOKEN: 'my-own-secret',
      ...env,
    },
  })
  return new Promise((done, failed) => {
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on('error', failed)
    child.on('close', (code) => done({ output, code }))
  })
}

describe.each([COMMENT, GATE])('$name on a pull request', ({ script, marker }) => {
  it.each([0, 1, 100, 101, 250])(
    'posts one comment after %i others, and updates it in the next run',
    async (count) => {
      talk(count)

      await start(script)
      const [posted] = sticky(marker)
      const firstText = posted?.body
      talk(120)
      const second = await start(script)

      expect(second.code).toBe(0)
      expect(sticky(marker)).toEqual([posted])
      expect(posted?.body).not.toBe(firstText)
      expect(writes().map(({ method }) => method)).toEqual(['POST', 'PATCH'])
      expect(comments).toHaveLength(count + 121)
    },
  )

  it.each([BOT, 'acme-tests[bot]', 'octocat'])(
    'leaves the comment of somebody else alone with the token of %s',
    async (login) => {
      viewer = login
      const theirs = `${marker}\n\nmine, do not touch`
      comments = [says('hubot', theirs), says('another-app[bot]', theirs)]

      await start(script)
      await start(script)

      expect(comments.map(({ user }) => user.login)).toEqual(['hubot', 'another-app[bot]', login])
      expect(comments.slice(0, 2).map(({ body }) => body)).toEqual([theirs, theirs])
      expect(writes().map(({ method }) => method)).toEqual(['POST', 'PATCH'])
    },
  )

  it.each([
    { status: 403, body: NOT_ACCESSIBLE, reason: 'Resource not accessible by integration' },
    { status: 404, body: { message: 'Not Found' }, reason: 'Not Found' },
  ])('says what to add to the workflow when a post is answered $status', async (answer) => {
    refuse = (request) => (isPost(request) ? answer : undefined)

    const { output, code } = await start(script)

    expect(code).toBe(0)
    expect(writes()).toHaveLength(1)
    expect(output).toContain(
      `skipped — could not post the comment. GitHub answered ${answer.status}: ${answer.reason}. ` +
        'The job needs "permissions: pull-requests: write", and a pull request from a fork gets a read-only token\n',
    )
  })

  it('says why Flakemetry refused, and does not ask again', async () => {
    flakemetry = {
      status: 401,
      body: { error: 'unauthorized', message: 'missing or invalid token' },
    }

    const { output, code } = await start(script, { FLAKEMETRY_RETRIES: '5' })

    expect(code).toBe(0)
    expect(requests).toHaveLength(1)
    expect(output).toContain(
      'skipped — Flakemetry answered 401: unauthorized: missing or invalid token\n',
    )
  })

  it('needs nothing outside the folder of the actions', async () => {
    const folder = join(mkdtempSync(join(tmpdir(), 'flakemetry-actions-')), 'actions')
    cpSync(actions, folder, { recursive: true })

    await start(script, { folder })

    expect(sticky(marker)).toHaveLength(1)
  })
})

describe('the comment', () => {
  const { script, marker } = COMMENT

  it('leaves alone a remark of its own account that only quotes the marker', async () => {
    viewer = 'octocat'
    const quote = `the action looks for \`${marker}\``
    comments = [says('octocat', quote)]

    await start(script)

    expect(comments.map(({ body }) => body === quote)).toEqual([true, false])
  })

  it.each([403, 404])(
    'goes on to the next comment when GitHub does not say whose token it is and answers %i',
    async (status) => {
      viewer = null
      const theirs = `${marker}\n\nmine, do not touch`
      comments = [says('hubot', theirs)]
      refuse = (request) =>
        isPatch(request) && request.id === 1 ? { status, body: NOT_ACCESSIBLE } : undefined

      await start(script)
      await start(script)
      await start(script)

      expect(comments).toHaveLength(2)
      expect(comments[0]?.body).toBe(theirs)
      expect(writes().map(({ method, id }) => (id ? `${method} ${id}` : method))).toEqual([
        'PATCH 1',
        'POST',
        'PATCH 1',
        'PATCH 2',
        'PATCH 1',
        'PATCH 2',
      ])
    },
  )

  it.each<{ what: string; answer: Refusal; attempts: number; reason: RegExp }>([
    {
      what: '403',
      answer: { status: 403, body: NOT_ACCESSIBLE },
      attempts: 1,
      reason:
        /answered 403: Resource not accessible by integration\. The job needs "permissions: pull-requests: write"$/m,
    },
    {
      what: '500',
      answer: { status: 500, body: { message: 'Server Error' } },
      attempts: 3,
      reason: /answered 500: Server Error$/m,
    },
    { what: 'nothing', answer: 'hangs up', attempts: 3, reason: /failed: fetch failed: \w+$/m },
    {
      what: 'a page',
      answer: { status: 200, body: '<html>Sign in</html>' },
      attempts: 1,
      reason: /failed: Unexpected token/,
    },
    {
      what: 'no list',
      answer: { status: 200, body: { message: 'hello' } },
      attempts: 1,
      reason: /something that is not a list$/m,
    },
  ])(
    'posts nothing when the comments are answered with $what',
    { timeout: 20_000 },
    async ({ answer, attempts, reason }) => {
      talk(150)
      refuse = (request) => (isList(request) && request.page === 2 ? answer : undefined)

      const { output, code } = await start(script)

      expect(code).toBe(0)
      expect(writes()).toEqual([])
      expect(requests.filter(({ page }) => page === 2)).toHaveLength(attempts)
      expect(output).toMatch(/skipped — could not read the comments .*so nothing is posted\. /)
      expect(output).toMatch(reason)
    },
  )

  it('asks again when GitHub fails for a moment', async () => {
    comments = [says(BOT, marker)]
    refuse = (request, attempt) =>
      attempt === 1 && !isStatus(request) ? { status: 502, body: '<html></html>' } : undefined

    await start(script)

    expect(comments).toHaveLength(1)
    expect(comments[0]?.body).toContain('run')
  })

  it('posts nothing when it cannot read every comment there is', async () => {
    talk(3001)

    const { output } = await start(script)

    expect(writes()).toEqual([])
    expect(output).toMatch(/so nothing is posted\. It has more than 3000$/m)
  })

  it('does not post a second comment when it may not update its own', async () => {
    comments = [says(BOT, marker)]
    refuse = (request) => (isPatch(request) ? { status: 403, body: NOT_ACCESSIBLE } : undefined)

    const { output, code } = await start(script)

    expect(code).toBe(0)
    expect(comments).toHaveLength(1)
    expect(writes()).toHaveLength(1)
    expect(output).toMatch(
      /could not update the comment\. GitHub answered 403: .*pull-requests: write.*from a fork/,
    )
  })

  it('posts a new comment when its own was deleted a moment ago', async () => {
    comments = [says(BOT, marker)]
    refuse = (request) => {
      if (!isPatch(request)) return undefined
      comments = []
      return { status: 404, body: { message: 'Not Found' } }
    }

    await start(script)

    expect(sticky(marker)).toHaveLength(1)
    expect(writes().map(({ method }) => method)).toEqual(['PATCH', 'POST'])
  })

  it('names what is wrong with a comment GitHub cannot take', async () => {
    refuse = (request) =>
      isPost(request)
        ? {
            status: 422,
            body: {
              message: 'Validation Failed',
              errors: [
                { field: 'data', message: 'Body is too long (maximum is 65536 characters)' },
              ],
            },
          }
        : undefined

    const { output } = await start(script)

    expect(output).toMatch(/422: Validation Failed: data: Body is too long .*characters\)$/m)
  })

  it.each<Refusal>([{ status: 502 }, 'hangs up'])(
    'does not post again when the answer to a post is %j, which may have worked',
    async (answer) => {
      refuse = (request) => (isPost(request) ? answer : undefined)

      await start(script)

      expect(writes()).toHaveLength(1)
    },
  )

  it('waits for a short limit and gives up on a long one', async () => {
    const limited = (seconds: string): Answer => ({
      status: 429,
      body: { message: 'You have exceeded a secondary rate limit' },
      headers: { 'retry-after': seconds },
    })
    refuse = (request, attempt) => (isPost(request) && attempt === 1 ? limited('1') : undefined)
    await start(script)
    expect(sticky(marker)).toHaveLength(1)

    refuse = (request) => (isPatch(request) ? limited('60') : undefined)
    const { output } = await start(script)
    expect(writes().map(({ method }) => method)).toEqual(['POST', 'POST', 'PATCH'])
    expect(output).toMatch(/429: You have exceeded a secondary rate limit$/m)
  })

  it('does not blame the permissions, or somebody else, for a rate limit', async () => {
    viewer = null
    comments = [says(BOT, marker)]
    refuse = (request) =>
      isPatch(request)
        ? { status: 403, body: { message: 'API rate limit exceeded for installation.' } }
        : undefined

    const { output } = await start(script)

    expect(comments).toHaveLength(1)
    expect(output).toMatch(/403: API rate limit exceeded for installation$/m)
  })

  it('prints what GitHub says in one line of a fair length, with no token in it', async () => {
    const message =
      '\n::error::one\r::error::two\u001b[31m ##[error]three my-own-secret ghs_abc123 ' +
      'x'.repeat(5000)
    refuse = (request) => (isPost(request) ? { status: 403, body: { message } } : undefined)

    const { output } = await start(script)
    const line = output.split('\n').find((text) => text.includes('could not')) ?? ''

    expect(line).toContain('403: ::error::one ::error::two ## [error]three *** *** xxx')
    expect(line.length).toBeLessThan(600)
    expect(output.split(/[\r\n]/).filter((text) => /^\s*::|##\[/.test(text))).toEqual([])
  })

  it('says that Flakemetry cannot be reached', async () => {
    flakemetry = 'hangs up'

    const { output, code } = await start(script)

    expect(code).toBe(0)
    expect(output).toMatch(/skipped — the request to Flakemetry failed: fetch failed: \w+$/m)
  })

  it('does not wait long for a GitHub that stays silent', { timeout: 20_000 }, async () => {
    refuse = (request) => (isList(request) ? 'stays silent' : undefined)

    const { output, code } = await start(script)

    expect(code).toBe(0)
    expect(requests.filter(isList)).toHaveLength(1)
    expect(output).toMatch(
      /so nothing is posted\. The request to GitHub failed: no answer in time$/m,
    )
  })

  it.each(['null', 'no json', '{"pull_request":null}'])(
    'does not fail the job on an event that says %s',
    async (event) => {
      const path = join(mkdtempSync(join(tmpdir(), 'flakemetry-event-')), 'event.json')
      writeFileSync(path, event)

      const { output, code } = await start(script, { GITHUB_EVENT_PATH: path })

      expect(code).toBe(0)
      expect(output).toBe('flakemetry: skipped — not a pull request, nothing to comment on\n')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'does not fail the job on a runner that has no Node.js',
    () => {
      const action = readFileSync(join(actions, 'flakemetry-pr-comment/action.yml'), 'utf8')
      const command = /run: \|\n((?: {8}.*\n)+)/.exec(action)?.[1] ?? 'exit 9'

      const { status, stdout } = spawnSync('/bin/bash', ['-e', '-o', 'pipefail', '-c', command], {
        env: { PATH: '/nowhere', GITHUB_ACTION_PATH: join(actions, 'flakemetry-pr-comment') },
        encoding: 'utf8',
      })

      expect(status).toBe(0)
      expect(stdout).toContain('needs Node.js 18')
    },
  )
})

describe('the gate', () => {
  it.each([
    { verdict: 'pass', newFailures: 0, code: 0, line: 'passed' },
    { verdict: 'block', newFailures: 1, code: 1, line: 'blocked' },
  ])('ends as the verdict says when GitHub refuses everything: $verdict', async (expected) => {
    const { verdict, newFailures } = expected
    run.gate = { verdict, newFailures, knownFlakes: 0, tests: [] }
    refuse = () => ({ status: 403, body: NOT_ACCESSIBLE })

    const { output, code } = await start(GATE.script)

    expect(code).toBe(expected.code)
    expect(output).toContain(`flakemetry-gate: ${expected.line}`)
    expect(output).toMatch(/comment skipped — could not read the comments/)
    expect(output).toMatch(
      /status skipped — could not set the commit status\. GitHub answered 403: Resource .*"permissions: statuses: write"/,
    )
  })

  it('sets the status when the comment could not be posted', async () => {
    refuse = (request) => (isPost(request) ? { status: 403, body: NOT_ACCESSIBLE } : undefined)

    await start(GATE.script)

    expect(requests.filter(isStatus)).toHaveLength(1)
  })

  const known = { title: 'pays', filePath: 'a.ts', classification: 'known_flake', status: 'fail' }

  it('names the new failures when it only reports', async () => {
    run.gate = {
      verdict: 'pass',
      newFailures: 2,
      knownFlakes: 1,
      tests: [known],
      progress: { complete: true, waiting: false, reason: null },
    }

    const { output } = await start(GATE.script, { FLAKEMETRY_STRICTNESS: 'off' })

    expect(output).toContain('flakemetry-gate: report only — 2 new failure(s), 1 known flake(s)')
    expect(output).toContain('pays is a known flake — not blocking this build')
  })

  it('does not say that a known flake is harmless when it blocks', async () => {
    run.gate = {
      verdict: 'block',
      newFailures: 0,
      knownFlakes: 2,
      tests: [known, { ...known, quarantined: true }],
      progress: { complete: true, waiting: false, reason: null },
    }

    const { output } = await start(GATE.script, { FLAKEMETRY_STRICTNESS: 'any' })

    expect(output).toContain('flakemetry-gate: blocked — no new failures, 2 known flake(s)')
    expect(output).not.toContain('not blocking this build')
  })

  it('lets no name of a test start a workflow command', async () => {
    const name = 'login\r:::add-mask:::a\n##[stop-commands]x'
    run.gate = {
      verdict: 'pass',
      newFailures: 0,
      knownFlakes: 1,
      tests: [{ title: name, filePath: name, classification: 'known_flake', status: 'fail' }],
      progress: { complete: false, waiting: false, reason: 'shard\n::error::x' },
    }

    const { output } = await start(GATE.script)

    const shown = 'login :add-mask:a ## [stop-commands]x'
    expect(output.split(/[\r\n]/)).toEqual([
      `::warning file=${shown},line=1,title=Flakemetry — known flake::${shown} is a known flake — not blocking this build`,
      '::warning title=Flakemetry — incomplete gate::shard :error:x',
      'flakemetry-gate: no verdict yet — no new failures, 1 known flake(s), incomplete: shard ::error::x',
      '',
    ])
  })
})
