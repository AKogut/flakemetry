import { readFileSync } from 'node:fs'

const MARKER = '<!-- flakemetry:pr-comment -->'

const endpoint = (process.env.FLAKEMETRY_ENDPOINT || '').replace(/\/+$/, '')
const token = process.env.FLAKEMETRY_TOKEN || ''
const githubToken = process.env.GITHUB_TOKEN || ''
const retries = Math.max(1, Number(process.env.FLAKEMETRY_RETRIES || '10') || 10)
const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '')
const repo = process.env.GITHUB_REPOSITORY || ''

const done = (message) => {
  process.stdout.write(`flakemetry: ${message}\n`)
  process.exit(0)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const readEvent = () => {
  const path = process.env.GITHUB_EVENT_PATH
  if (!path) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
}

if (!endpoint || !token) done('skipped — endpoint and token are required')
if (!githubToken) done('skipped — a GitHub token is required to post the comment')

const event = readEvent()
const prNumber = event.pull_request?.number ?? event.number
if (!prNumber) done('skipped — not a pull request, nothing to comment on')

const headSha = event.pull_request?.head?.sha || ''
const workflowSha = process.env.GITHUB_SHA || ''
const candidates = process.env.FLAKEMETRY_COMMIT_SHA
  ? [process.env.FLAKEMETRY_COMMIT_SHA]
  : process.env.GITHUB_EVENT_NAME === 'pull_request'
    ? [workflowSha, headSha]
    : [headSha || workflowSha]
const [commitSha, fallbackSha] = [...new Set(candidates.filter(Boolean))]
if (!commitSha) done('skipped — no commit sha to summarize')

let unprocessed = null

const askSummary = async (sha) => {
  try {
    const response = await fetch(
      `${endpoint}/v1/runs/summary?commitSha=${encodeURIComponent(sha)}`,
      {
        headers: { authorization: `Bearer ${token}` },
      },
    )
    const body = response.ok ? await response.json() : null
    if (!body?.found && body?.progress?.reason) unprocessed = body.progress.reason
    return body?.found ? body : null
  } catch {
    return null
  }
}

const fetchSummary = async (sha, attemptsToFind) => {
  let latest = null
  for (let attempt = 1; ; attempt += 1) {
    latest = (await askSummary(sha)) ?? latest
    const isWorthAsking = !latest || latest.summary?.progress?.waiting === true
    if (!isWorthAsking || attempt >= (latest ? retries : attemptsToFind)) return latest
    await sleep(3000)
  }
}

const result =
  (await fetchSummary(commitSha, retries)) ??
  (fallbackSha ? await fetchSummary(fallbackSha, 1) : null)
if (!result) {
  done(
    `skipped — no processed run found for ${commitSha.slice(0, 7)} yet${unprocessed ? `, ${unprocessed}` : ''}`,
  )
}
const { markdown } = result
const progress = result.summary?.progress
const incomplete = progress?.complete === false ? `, which is incomplete: ${progress.reason}` : ''

const gh = (path, init = {}) =>
  fetch(`${apiBase}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${githubToken}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'flakemetry-pr-comment',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  })

try {
  const listed = await gh(`/repos/${repo}/issues/${prNumber}/comments?per_page=100`)
  const comments = listed.ok ? await listed.json() : []
  const existing = Array.isArray(comments)
    ? comments.find((comment) => typeof comment.body === 'string' && comment.body.includes(MARKER))
    : undefined

  const answer = existing
    ? await gh(`/repos/${repo}/issues/comments/${existing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ body: markdown }),
      })
    : await gh(`/repos/${repo}/issues/${prNumber}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: markdown }),
      })

  if (!answer.ok) done(`skipped — GitHub API returned ${answer.status}`)
  done(`${existing ? 'updated' : 'posted'} the sticky PR comment${incomplete}`)
} catch (error) {
  done(`skipped — ${error.message}`)
}
