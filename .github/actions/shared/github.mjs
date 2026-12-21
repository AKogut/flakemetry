import { setTimeout as sleep } from 'node:timers/promises'

import { describeFailure, describeRefusal } from './answers.mjs'

const ANSWER_MS = 10_000
const ATTEMPTS = 3
const LONGEST_PAUSE_MS = 5_000
const COMMENTS_PER_PAGE = 100
const MAX_PAGES = 30

const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '')
const graphqlUrl = process.env.GITHUB_GRAPHQL_URL || 'https://api.github.com/graphql'
const token = process.env.GITHUB_TOKEN || ''
const repo = process.env.GITHUB_REPOSITORY || ''

class GitHubError extends Error {
  constructor(purpose, reason, status = null) {
    super(`could not ${purpose}. ${reason}`)
    this.status = status
  }
}

const isRateLimit = (status, reason) =>
  status === 429 || (status === 403 && /rate limit/i.test(reason))

const explain = (status, reason, { method, permission }) => {
  const answer = `GitHub answered ${reason.replace(/\.$/, '')}`
  if (![403, 404].includes(status) || isRateLimit(status, reason)) return answer
  const fork = method === 'GET' ? '' : ', and a pull request from a fork gets a read-only token'
  return `${answer}. The job needs "permissions: ${permission}: write"${fork}`
}

const requestFailed = (error) => `The request to GitHub failed: ${describeFailure(error)}`

const pauseAfter = (response, attempt) => {
  const asked = Number(response?.headers.get('retry-after'))
  return asked > 0 ? asked * 1000 : attempt * 1000
}

const ask = async (purpose, url, options = {}) => {
  const { method = 'GET', body, permission = 'pull-requests', isRepeatable = true } = options
  for (let attempt = 1; ; attempt += 1) {
    let response
    let failure
    try {
      response = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'flakemetry-action',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(ANSWER_MS),
      })
    } catch (error) {
      failure = error
    }
    if (response?.ok) return response

    const mayPass = response
      ? response.status === 429 || (isRepeatable && response.status >= 500)
      : isRepeatable && failure.name !== 'TimeoutError'
    const pause = pauseAfter(response, attempt)
    if (mayPass && attempt < ATTEMPTS && pause <= LONGEST_PAUSE_MS) {
      response?.body?.cancel().catch(() => undefined)
      await sleep(pause)
      continue
    }
    if (!response) throw new GitHubError(purpose, requestFailed(failure))
    const reason = await describeRefusal(response)
    throw new GitHubError(
      purpose,
      explain(response.status, reason, { method, permission }),
      isRateLimit(response.status, reason) ? 429 : response.status,
    )
  }
}

const readList = async (purpose, response) => {
  try {
    const list = await response.json()
    if (Array.isArray(list)) return list
  } catch (error) {
    throw new GitHubError(purpose, requestFailed(error))
  }
  throw new GitHubError(purpose, 'GitHub answered with something that is not a list')
}

async function* commentsThatStartWith(marker, prNumber) {
  const purpose = 'read the comments of the pull request, so nothing is posted'
  const url = `${apiBase}/repos/${repo}/issues/${prNumber}/comments?per_page=${COMMENTS_PER_PAGE}`
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await ask(purpose, `${url}&page=${page}`)
    for (const comment of await readList(purpose, response)) {
      if (typeof comment?.body !== 'string') continue
      if (comment.body.trimStart().startsWith(marker)) yield comment
    }
    if (!/;\s*rel="next"/.test(response.headers.get('link') ?? '')) return
  }
  throw new GitHubError(purpose, `It has more than ${MAX_PAGES * COMMENTS_PER_PAGE}`)
}

const askWhoseToken = async () => {
  try {
    const response = await ask('read the name of the token', graphqlUrl, {
      method: 'POST',
      body: { query: 'query { viewer { login } }' },
    })
    return (await response.json()).data.viewer.login ?? null
  } catch {
    return null
  }
}

export const keepOneComment = async ({ marker, markdown, prNumber }) => {
  const body = { body: markdown.startsWith(marker) ? markdown : `${marker}\n\n${markdown}` }
  let self
  for await (const comment of commentsThatStartWith(marker, prNumber)) {
    if (self === undefined) self = await askWhoseToken()
    if (self !== null && comment.user?.login !== self) continue
    try {
      await ask('update the comment', `${apiBase}/repos/${repo}/issues/comments/${comment.id}`, {
        method: 'PATCH',
        body,
      })
      return 'updated'
    } catch (error) {
      const isGone = error.status === 404
      const isSomebodyElses = self === null && error.status === 403
      if (!isGone && !isSomebodyElses) throw error
    }
  }
  await ask('post the comment', `${apiBase}/repos/${repo}/issues/${prNumber}/comments`, {
    method: 'POST',
    body,
    isRepeatable: false,
  })
  return 'posted'
}

export const setStatus = (sha, status) =>
  ask('set the commit status', `${apiBase}/repos/${repo}/statuses/${sha}`, {
    method: 'POST',
    body: status,
    permission: 'statuses',
  })
