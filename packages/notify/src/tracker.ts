import { dropBody, errorExcerpt } from './excerpt'

export interface TrackerTicket {
  externalId: string
  url: string
}

export interface FiledIssue extends TrackerTicket {
  body: string
}

export interface TrackerProvider {
  readonly name: string
  holds: (issueUrl: string) => boolean
  find: (externalId: string) => Promise<FiledIssue | null>
  filedSince: (since: Date, label: string) => Promise<FiledIssue[]>
  create: (input: { title: string; body: string; labels: string[] }) => Promise<TrackerTicket>
  update: (externalId: string, body: string) => Promise<void>
  comment: (externalId: string, body: string) => Promise<void>
  close: (externalId: string, comment: string) => Promise<void>
  reopen: (externalId: string, comment: string) => Promise<void>
}

export interface GithubTrackerOptions {
  repository: string
  token: string
  apiBase?: string
  fetchImpl?: typeof fetch
}

export const TRACKER_REQUEST_TIMEOUT_MS = 30_000

const GONE = 410
const NOT_FOUND = 404

export class TrackerRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'TrackerRequestError'
  }
}

export const isIssueGone = (error: unknown): boolean =>
  error instanceof TrackerRequestError && error.status === GONE

const REDIRECTS = [301, 302, 307, 308]
const MAX_REDIRECTS = 3

const requestOnOneServer = async (
  fetchImpl: typeof fetch,
  subject: string,
  url: string,
  init: RequestInit,
): Promise<Response> => {
  const { origin } = new URL(url)
  let address = url
  for (let redirects = 0; ; redirects += 1) {
    const response = await fetchImpl(address, { ...init, redirect: 'manual' })
    const location = REDIRECTS.includes(response.status) ? response.headers.get('location') : null
    if (!location) return response
    dropBody(response)
    const next = new URL(location, address)
    if (next.origin !== origin) {
      throw new TrackerRequestError(
        `${subject} failed: ${response.status}, the server sends to ${next.origin}, and the token is not sent to another server`,
        response.status,
      )
    }
    if (redirects === MAX_REDIRECTS) {
      throw new TrackerRequestError(
        `${subject} failed: ${response.status}, more than ${MAX_REDIRECTS} redirects`,
        response.status,
      )
    }
    address = next.href
  }
}

const nullWhenMissing = (error: unknown): null => {
  if (isIssueGone(error)) return null
  if (error instanceof TrackerRequestError && error.status === NOT_FOUND) return null
  throw error
}

const isUrlIn = (repository: string, url: string): boolean =>
  url.toLowerCase().includes(`/${repository.toLowerCase()}/`)

const ISSUES_PER_PAGE = 100
const MAX_ISSUE_PAGES = 5

const readPages = async (readPage: (page: number) => Promise<unknown>): Promise<unknown[]> => {
  const issues: unknown[] = []
  for (let page = 1; page <= MAX_ISSUE_PAGES; page += 1) {
    const found = await readPage(page)
    if (!Array.isArray(found)) throw new Error('the tracker did not answer with a list of issues')
    issues.push(...found)
    if (found.length < ISSUES_PER_PAGE) break
  }
  return issues
}

const REPOSITORY_PATTERN = /^[\w.-]+\/[\w.-]+$/
const GITLAB_PREFIX = 'gitlab:'
const GITLAB_PROJECT_PATTERN = /^[\w.-]+(?:\/[\w.-]+)+$/

const trimTrailingSlashes = (value: string): string => {
  let end = value.length
  while (end > 0 && value[end - 1] === '/') end -= 1
  return value.slice(0, end)
}

const isGitlabRepository = (value: string): boolean =>
  value.startsWith(GITLAB_PREFIX) && GITLAB_PROJECT_PATTERN.test(value.slice(GITLAB_PREFIX.length))

export const isValidRepository = (value: string): boolean =>
  REPOSITORY_PATTERN.test(value) || isGitlabRepository(value)

interface GithubIssue {
  number: number
  html_url?: string
  body?: string | null
}

const filedOnGithub = (issue: GithubIssue): FiledIssue => ({
  externalId: String(issue.number),
  url: issue.html_url ?? '',
  body: issue.body ?? '',
})

class GithubTracker implements TrackerProvider {
  readonly name = 'github'
  private readonly apiBase: string
  private readonly fetchImpl: typeof fetch

  constructor(private readonly options: GithubTrackerOptions) {
    this.apiBase = options.apiBase ?? 'https://api.github.com'
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  private async request(path: string, method: string, body?: unknown): Promise<unknown> {
    const response = await requestOnOneServer(
      this.fetchImpl,
      `github ${method} ${path}`,
      `${this.apiBase}/repos/${this.options.repository}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${this.options.token}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'x-github-api-version': '2022-11-28',
        },
        signal: AbortSignal.timeout(TRACKER_REQUEST_TIMEOUT_MS),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    )
    if (!response.ok) {
      throw new TrackerRequestError(
        `github ${method} ${path} failed: ${response.status} ${await errorExcerpt(response)}`,
        response.status,
      )
    }
    return response.json().catch(() => ({}))
  }

  async filedSince(since: Date, label: string): Promise<FiledIssue[]> {
    const query = new URLSearchParams({
      labels: label,
      state: 'all',
      since: since.toISOString(),
      sort: 'created',
      direction: 'desc',
      per_page: String(ISSUES_PER_PAGE),
    })
    const issues = await readPages((page) => this.request(`/issues?${query}&page=${page}`, 'GET'))
    return (issues as GithubIssue[]).map(filedOnGithub)
  }

  holds(issueUrl: string): boolean {
    return isUrlIn(this.options.repository, issueUrl)
  }

  async find(externalId: string): Promise<FiledIssue | null> {
    const issue = await this.request(`/issues/${externalId}`, 'GET').catch(nullWhenMissing)
    return issue ? filedOnGithub(issue as GithubIssue) : null
  }

  async create(input: { title: string; body: string; labels: string[] }): Promise<TrackerTicket> {
    const created = (await this.request('/issues', 'POST', input)) as {
      number?: number
      html_url?: string
    }
    if (created.number === undefined) throw new Error('github issue create returned no number')
    return { externalId: String(created.number), url: created.html_url ?? '' }
  }

  async update(externalId: string, body: string): Promise<void> {
    await this.request(`/issues/${externalId}`, 'PATCH', { body })
  }

  async comment(externalId: string, body: string): Promise<void> {
    await this.request(`/issues/${externalId}/comments`, 'POST', { body })
  }

  async close(externalId: string, comment: string): Promise<void> {
    await this.comment(externalId, comment)
    await this.request(`/issues/${externalId}`, 'PATCH', {
      state: 'closed',
      state_reason: 'completed',
    })
  }

  async reopen(externalId: string, comment: string): Promise<void> {
    await this.request(`/issues/${externalId}`, 'PATCH', { state: 'open' })
    await this.comment(externalId, comment)
  }
}

export const createGithubTracker = (options: GithubTrackerOptions): TrackerProvider => {
  if (!REPOSITORY_PATTERN.test(options.repository)) {
    throw new Error(`repository must look like owner/name, got "${options.repository}"`)
  }
  return new GithubTracker(options)
}

export interface GitlabTrackerOptions {
  project: string
  token: string
  apiBase?: string
  fetchImpl?: typeof fetch
}

interface GitlabIssue {
  iid: number
  web_url?: string
  description?: string | null
}

const filedOnGitlab = (issue: GitlabIssue): FiledIssue => ({
  externalId: String(issue.iid),
  url: issue.web_url ?? '',
  body: issue.description ?? '',
})

class GitlabTracker implements TrackerProvider {
  readonly name = 'gitlab'
  private readonly projectUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(private readonly options: GitlabTrackerOptions) {
    const base = trimTrailingSlashes(options.apiBase ?? 'https://gitlab.com')
    this.projectUrl = `${base}/api/v4/projects/${encodeURIComponent(options.project)}`
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  private async request(path: string, method: string, body?: unknown): Promise<unknown> {
    const response = await requestOnOneServer(
      this.fetchImpl,
      `gitlab ${method} ${path}`,
      `${this.projectUrl}${path}`,
      {
        method,
        headers: {
          'private-token': this.options.token,
          'content-type': 'application/json',
        },
        signal: AbortSignal.timeout(TRACKER_REQUEST_TIMEOUT_MS),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    )
    if (!response.ok) {
      throw new TrackerRequestError(
        `gitlab ${method} ${path} failed: ${response.status} ${await errorExcerpt(response)}`,
        response.status,
      )
    }
    return response.json().catch(() => ({}))
  }

  async filedSince(since: Date, label: string): Promise<FiledIssue[]> {
    const query = new URLSearchParams({
      labels: label,
      scope: 'all',
      created_after: since.toISOString(),
      order_by: 'created_at',
      sort: 'desc',
      per_page: String(ISSUES_PER_PAGE),
    })
    const issues = await readPages((page) => this.request(`/issues?${query}&page=${page}`, 'GET'))
    return (issues as GitlabIssue[]).map(filedOnGitlab)
  }

  holds(issueUrl: string): boolean {
    return isUrlIn(this.options.project, issueUrl)
  }

  async find(externalId: string): Promise<FiledIssue | null> {
    const issue = await this.request(`/issues/${externalId}`, 'GET').catch(nullWhenMissing)
    return issue ? filedOnGitlab(issue as GitlabIssue) : null
  }

  async create(input: { title: string; body: string; labels: string[] }): Promise<TrackerTicket> {
    const created = (await this.request('/issues', 'POST', {
      title: input.title,
      description: input.body,
      labels: input.labels.join(','),
    })) as { iid?: number; web_url?: string }
    if (created.iid === undefined) throw new Error('gitlab issue create returned no iid')
    return { externalId: String(created.iid), url: created.web_url ?? '' }
  }

  async update(externalId: string, body: string): Promise<void> {
    await this.request(`/issues/${externalId}`, 'PUT', { description: body })
  }

  async comment(externalId: string, body: string): Promise<void> {
    await this.request(`/issues/${externalId}/notes`, 'POST', { body })
  }

  async close(externalId: string, comment: string): Promise<void> {
    await this.comment(externalId, comment)
    await this.request(`/issues/${externalId}`, 'PUT', { state_event: 'close' })
  }

  async reopen(externalId: string, comment: string): Promise<void> {
    await this.request(`/issues/${externalId}`, 'PUT', { state_event: 'reopen' })
    await this.comment(externalId, comment)
  }
}

export const createGitlabTracker = (options: GitlabTrackerOptions): TrackerProvider => {
  if (!GITLAB_PROJECT_PATTERN.test(options.project)) {
    throw new Error(`project must look like group/name, got "${options.project}"`)
  }
  return new GitlabTracker(options)
}

export interface TrackerFromRepositoryOptions {
  repository: string
  token: string
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
}

export const createTrackerFor = (options: TrackerFromRepositoryOptions): TrackerProvider => {
  if (options.repository.startsWith(GITLAB_PREFIX)) {
    return createGitlabTracker({
      project: options.repository.slice(GITLAB_PREFIX.length),
      token: options.token,
      apiBase: options.env?.FLAKEMETRY_TRACKER_GITLAB_URL?.trim() || undefined,
      fetchImpl: options.fetchImpl,
    })
  }
  return createGithubTracker({
    repository: options.repository,
    token: options.token,
    fetchImpl: options.fetchImpl,
  })
}

/**
 * Null when no token is configured, which is what keeps the whole feature off by default —
 * an instance that has not been given credentials must never half-file tickets.
 */
export const resolveTrackerToken = (env: Record<string, string | undefined>): string | null => {
  const token = env.FLAKEMETRY_TRACKER_TOKEN?.trim()
  return token ? token : null
}
