import { appendFileSync, readFileSync } from 'node:fs'

const MARKER = '<!-- flakemetry:pr-gate -->'
const STATUS_CONTEXT = 'flakemetry/gate'
const STATUS_DESCRIPTION_LIMIT = 140

const endpoint = (process.env.FLAKEMETRY_ENDPOINT || '').replace(/\/+$/, '')
const token = process.env.FLAKEMETRY_TOKEN || ''
const githubToken = process.env.GITHUB_TOKEN || ''
const strictness = process.env.FLAKEMETRY_STRICTNESS || 'new'
const failOnGate = (process.env.FLAKEMETRY_FAIL_ON_GATE || 'true') !== 'false'
const retries = Math.max(1, Number(process.env.FLAKEMETRY_RETRIES || '10') || 10)
const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '')
const repo = process.env.GITHUB_REPOSITORY || ''

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const note = (message) => process.stdout.write(`flakemetry-gate: ${message}\n`)

const skip = (message) => {
  note(`skipped — ${message}`)
  process.exit(0)
}

const summary = (text) => {
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
    } catch {}
  }
}

const readEvent = () => {
  const path = process.env.GITHUB_EVENT_PATH
  if (!path) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
}

if (!endpoint || !token) skip('endpoint and token are required')

const event = readEvent()
const headSha = event.pull_request?.head?.sha || ''
const workflowSha = process.env.GITHUB_SHA || ''
const candidates = process.env.FLAKEMETRY_COMMIT_SHA
  ? [process.env.FLAKEMETRY_COMMIT_SHA]
  : process.env.GITHUB_EVENT_NAME === 'pull_request'
    ? [workflowSha, headSha]
    : [headSha || workflowSha]
const [commitSha, fallbackSha] = [...new Set(candidates.filter(Boolean))]
if (!commitSha) skip('no commit sha to gate')

const baseBranch = process.env.FLAKEMETRY_BASE_BRANCH || event.pull_request?.base?.ref || ''
if (!baseBranch) skip('no base branch to compare against')

let unprocessed = null

const askGate = async (sha) => {
  const url = `${endpoint}/v1/runs/gate?commitSha=${encodeURIComponent(sha)}&baseBranch=${encodeURIComponent(
    baseBranch,
  )}&strictness=${encodeURIComponent(strictness)}`
  try {
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    const body = response.ok ? await response.json() : null
    if (!body?.found && body?.progress?.reason) unprocessed = body.progress.reason
    return body?.found ? body : null
  } catch {
    return null
  }
}

const fetchGate = async (sha, attemptsToFind) => {
  let latest = null
  for (let attempt = 1; ; attempt += 1) {
    latest = (await askGate(sha)) ?? latest
    const isWorthAsking = !latest || latest.gate.progress?.waiting === true
    if (!isWorthAsking || attempt >= (latest ? retries : attemptsToFind)) return latest
    await sleep(3000)
  }
}

const gh = (path, init = {}) =>
  fetch(`${apiBase}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${githubToken}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'flakemetry-gate',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  })

const postComment = async (markdown, prNumber) => {
  if (!githubToken || !prNumber) return
  try {
    const listed = await gh(`/repos/${repo}/issues/${prNumber}/comments?per_page=100`)
    const comments = listed.ok ? await listed.json() : []
    const existing = Array.isArray(comments)
      ? comments.find(
          (comment) => typeof comment.body === 'string' && comment.body.includes(MARKER),
        )
      : undefined
    if (existing) {
      await gh(`/repos/${repo}/issues/comments/${existing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ body: markdown }),
      })
    } else {
      await gh(`/repos/${repo}/issues/${prNumber}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: markdown }),
      })
    }
  } catch {}
}

const postStatus = async (state, description) => {
  if (!githubToken || !repo) return
  try {
    await gh(`/repos/${repo}/statuses/${headSha || commitSha}`, {
      method: 'POST',
      body: JSON.stringify({ state, context: STATUS_CONTEXT, description }),
    })
  } catch {}
}

const result =
  (await fetchGate(commitSha, retries)) ?? (fallbackSha ? await fetchGate(fallbackSha, 1) : null)
if (!result) {
  skip(
    `no processed run found for ${commitSha.slice(0, 7)} yet${unprocessed ? `, ${unprocessed}` : ''}`,
  )
}

const gate = result.gate
const missing = gate.progress?.complete === false ? gate.progress.reason : null
const prNumber = event.pull_request?.number ?? event.number

const annotationText = (value) => String(value).replace(/\r?\n/g, ' ').replace(/::/g, ':')

const emitCommand = (line) => process.stdout.write(`${line}\n`)

const annotate = () => {
  for (const test of gate.tests || []) {
    const where = `file=${annotationText(test.filePath)},line=1`
    const score = typeof test.score === 'number' ? ` (flaky score ${test.score.toFixed(2)})` : ''
    const title = annotationText(test.title)
    if (test.classification === 'new_failure') {
      emitCommand(
        `::error ${where},title=Flakemetry — new failure::${title} newly ${test.status === 'fail' ? 'failed' : 'flaked'} against ${baseBranch}${score}`,
      )
    } else if (test.quarantined) {
      emitCommand(
        `::notice ${where},title=Flakemetry — quarantined::${title} is quarantined${score} — not blocking this build`,
      )
    } else {
      emitCommand(
        `::warning ${where},title=Flakemetry — known flake::${title} is a known flake${score} — not blocking this build`,
      )
    }
  }
}

annotate()
const counts =
  gate.verdict === 'block'
    ? `${gate.newFailures} new failure(s), ${gate.knownFlakes} known flake(s)`
    : `no new failures, ${gate.knownFlakes} known flake(s)`
const description = missing ? `${counts}, incomplete: ${missing}` : counts

const stateOfGate = () => {
  if (gate.verdict === 'block') return 'failure'
  return gate.progress?.waiting === true ? 'pending' : 'success'
}

if (missing) {
  emitCommand(`::warning title=Flakemetry — incomplete gate::${annotationText(missing)}`)
}
await postComment(result.markdown, prNumber)
await postStatus(stateOfGate(), description.slice(0, STATUS_DESCRIPTION_LIMIT))
summary(result.markdown)

if (gate.verdict === 'block') {
  note(`blocked — ${description}`)
  if (failOnGate) process.exit(1)
  process.exit(0)
}

note(`${missing ? 'no verdict yet' : 'passed'} — ${description}`)
