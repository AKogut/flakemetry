import { describe, expect, it, vi } from 'vitest'

import {
  createGithubTracker,
  createGitlabTracker,
  createTrackerFor,
  isValidRepository,
  TRACKER_REQUEST_TIMEOUT_MS,
} from '../tracker'

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

const pagesOf =
  (issues: readonly unknown[]) =>
  (url: string): unknown[] => {
    const { searchParams } = new URL(url)
    const size = Number(searchParams.get('per_page'))
    const page = Number(searchParams.get('page'))
    return issues.slice((page - 1) * size, page * size)
  }

const fakeFetch = (response: unknown = {}) => {
  const calls: Call[] = []
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: JSON.parse((init.body as string | undefined) ?? '{}'),
    })
    const answer = typeof response === 'function' ? response(url) : response
    return { ok: true, status: 200, json: async () => answer, text: async () => '' }
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

const PROJECT = 'https://gitlab.com/api/v4/projects/acme%2Fplatform%2Fweb'

const gitlabWith = (fetchImpl: typeof fetch) =>
  createGitlabTracker({ project: 'acme/platform/web', token: 'glpat-x', fetchImpl })

const gitlab = (response?: unknown) => {
  const { calls, fetchImpl } = fakeFetch(response)
  return { calls, tracker: gitlabWith(fetchImpl) }
}

const github = (fetchImpl?: typeof fetch) =>
  createGithubTracker({ repository: 'acme/web', token: 'ghp_x', fetchImpl })

describe('the GitLab tracker', () => {
  it('creates an issue, addressing the project by its encoded path', async () => {
    const { calls, tracker } = gitlab({ iid: 42, id: 9001, web_url: 'https://gitlab.com/i/42' })

    const ticket = await tracker.create({
      title: 'Flaky: logs in',
      body: 'why',
      labels: ['a', 'b'],
    })

    expect(ticket).toEqual({ externalId: '42', url: 'https://gitlab.com/i/42' })
    expect(calls[0]).toMatchObject({
      url: `${PROJECT}/issues`,
      method: 'POST',
      body: { title: 'Flaky: logs in', description: 'why', labels: 'a,b' },
    })
    expect(calls[0]?.headers['private-token']).toBe('glpat-x')
  })

  it('uses the per-project iid, not the global id', async () => {
    const { calls, tracker } = gitlab({ iid: 42, id: 9001 })
    const { externalId } = await tracker.create({ title: 't', body: 'b', labels: [] })
    await tracker.update(externalId, 'new')
    expect(calls[1]?.url).toBe(`${PROJECT}/issues/42`)
  })

  it('updates the description', async () => {
    const { calls, tracker } = gitlab()
    await tracker.update('42', 'new body')
    expect(calls[0]).toMatchObject({ method: 'PUT', body: { description: 'new body' } })
  })

  it('comments through notes', async () => {
    const { calls, tracker } = gitlab()
    await tracker.comment('42', 'hello')
    expect(calls[0]).toMatchObject({
      url: `${PROJECT}/issues/42/notes`,
      method: 'POST',
      body: { body: 'hello' },
    })
  })

  it('closes with a state event, after saying why', async () => {
    const { calls, tracker } = gitlab()
    await tracker.close('42', 'recovered')
    expect(calls.map((call) => call.body)).toEqual([
      { body: 'recovered' },
      { state_event: 'close' },
    ])
  })

  it('reopens with a state event, then says why', async () => {
    const { calls, tracker } = gitlab()
    await tracker.reopen('42', 'flaky again')
    expect(calls.map((call) => call.body)).toEqual([
      { state_event: 'reopen' },
      { body: 'flaky again' },
    ])
  })

  it('reports a refusal instead of swallowing it', async () => {
    const fetchImpl = vi.fn(async () => new Response('insufficient scope', { status: 403 }))
    const tracker = createGitlabTracker({ project: 'a/b', token: 't', fetchImpl })

    await expect(tracker.comment('1', 'x')).rejects.toThrow(/403 insufficient scope/)
  })

  it('refuses a project path that is not one', () => {
    expect(() => createGitlabTracker({ project: 'nope', token: 't' })).toThrow(/group\/name/)
  })

  it('encodes a path, so it cannot walk to another API route', async () => {
    const { calls, fetchImpl } = fakeFetch({ iid: 1 })
    const tracker = createGitlabTracker({ project: '../../admin', token: 't', fetchImpl })
    await tracker.comment('1', 'x')
    expect(calls[0]?.url).toContain('/projects/..%2F..%2Fadmin/')
  })
})

describe('whose an issue is', () => {
  it.each([
    ['https://github.com/acme/web/issues/12', true],
    ['https://github.com/Acme/Web/issues/12', true],
    ['https://github.com/acme/web-next/issues/12', false],
    ['https://github.com/other-acme/web/issues/12', false],
    ['', false],
  ])('knows from the address %s', (url, held) => {
    expect(github().holds(url)).toBe(held)
  })

  it('knows a GitLab project with its groups', () => {
    const { tracker } = gitlab()

    expect(tracker.holds('https://gitlab.com/acme/platform/web/-/issues/7')).toBe(true)
    expect(tracker.holds('https://gitlab.com/acme/web/-/issues/7')).toBe(false)
  })

  it('reads one issue of GitHub and of GitLab', async () => {
    const onGithub = fakeFetch({ number: 12, html_url: 'https://github.test/12', body: null })
    const onGitlab = gitlab({ iid: 7, web_url: 'https://gitlab.test/7', description: 'flaky' })

    expect(await github(onGithub.fetchImpl).find('12')).toEqual({
      externalId: '12',
      url: 'https://github.test/12',
      body: '',
    })
    expect(await onGitlab.tracker.find('7')).toEqual({
      externalId: '7',
      url: 'https://gitlab.test/7',
      body: 'flaky',
    })
    expect(onGitlab.calls[0]).toMatchObject({ method: 'GET', url: `${PROJECT}/issues/7` })
  })

  it.each([404, 410])('finds nothing when the tracker answers %i', async (status) => {
    const fetchImpl = (async () => new Response('{}', { status })) as typeof fetch

    expect(await github(fetchImpl).find('12')).toBeNull()
    expect(await gitlabWith(fetchImpl).find('12')).toBeNull()
  })

  it('does not take a refusal for a missing issue', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 403 })) as typeof fetch

    await expect(github(fetchImpl).find('12')).rejects.toThrow('403')
  })
})

describe('the issues filed since a day', () => {
  const SINCE = new Date('2026-12-01T10:00:00Z')

  it('asks GitLab for the labelled issues created since then, newest first', async () => {
    const { calls, tracker } = gitlab([
      { iid: 42, id: 9001, web_url: 'https://gitlab.com/i/42', description: 'why' },
      { iid: 41, id: 9000, web_url: 'https://gitlab.com/i/41', description: null },
    ])

    expect(await tracker.filedSince(SINCE, 'flaky-test')).toEqual([
      { externalId: '42', url: 'https://gitlab.com/i/42', body: 'why' },
      { externalId: '41', url: 'https://gitlab.com/i/41', body: '' },
    ])
    const { origin, pathname, searchParams } = new URL(calls[0]!.url)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe('GET')
    expect(`${origin}${pathname}`).toBe(`${PROJECT}/issues`)
    expect(Object.fromEntries(searchParams)).toMatchObject({
      labels: 'flaky-test',
      created_after: '2026-12-01T10:00:00.000Z',
      order_by: 'created_at',
      sort: 'desc',
    })
  })

  it('asks GitHub for open and closed ones', async () => {
    const { calls, fetchImpl } = fakeFetch([
      { number: 7, html_url: 'https://github.com/acme/web/issues/7', body: 'why' },
    ])
    const tracker = createGithubTracker({ repository: 'acme/web', token: 't', fetchImpl })

    expect(await tracker.filedSince(SINCE, 'flaky-test')).toEqual([
      { externalId: '7', url: 'https://github.com/acme/web/issues/7', body: 'why' },
    ])
    const { pathname, searchParams } = new URL(calls[0]!.url)
    expect(pathname).toBe('/repos/acme/web/issues')
    expect(Object.fromEntries(searchParams)).toMatchObject({
      labels: 'flaky-test',
      state: 'all',
      since: '2026-12-01T10:00:00.000Z',
      sort: 'created',
      direction: 'desc',
    })
  })

  it('reads on while the pages are full, and stops after 500 issues', async () => {
    const issues = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ iid: count - index }))

    const some = gitlab(pagesOf(issues(230)))
    expect(await some.tracker.filedSince(SINCE, 'flaky-test')).toHaveLength(230)
    expect(some.calls).toHaveLength(3)

    const many = gitlab(pagesOf(issues(900)))
    expect(await many.tracker.filedSince(SINCE, 'flaky-test')).toHaveLength(500)
  })

  it('refuses an answer that is not a list', async () => {
    const { tracker } = gitlab({ message: 'maintenance' })
    await expect(tracker.filedSince(SINCE, 'flaky-test')).rejects.toThrow(/list of issues/)
  })
})

describe('a tracker that does not answer', () => {
  it.each([
    ['GitLab', (fetchImpl: typeof fetch) => gitlabWith(fetchImpl)],
    [
      'GitHub',
      (fetchImpl: typeof fetch) =>
        createGithubTracker({ repository: 'acme/web', token: 't', fetchImpl }),
    ],
  ])('is given up on after a while: %s', async (_name, trackerOf) => {
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => AbortSignal.abort(new Error('no answer in time')))
    const silent = ((_url: string, { signal }: RequestInit) => {
      if (signal?.aborted) return Promise.reject(signal.reason)
      return Promise.reject(new Error('it would wait forever'))
    }) as unknown as typeof fetch

    try {
      await expect(trackerOf(silent).update('7', 'why')).rejects.toThrow('no answer in time')
      expect(timeout).toHaveBeenCalledWith(TRACKER_REQUEST_TIMEOUT_MS)
    } finally {
      timeout.mockRestore()
    }
  })
})

describe('a tracker that answers with a redirect', () => {
  const redirecting = (hops: Record<string, string>, status: number) => {
    const calls: { url: string; init: RequestInit }[] = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      const location = hops[url]
      return location
        ? new Response('{}', { status, headers: { location } })
        : new Response(JSON.stringify({ number: 7, html_url: 'https://github.com/i/7' }))
    }) as unknown as typeof fetch
    return { calls, fetchImpl }
  }
  const ISSUES = 'https://api.github.com/repos/acme/web/issues'

  it('files the issue in a repository that was renamed', async () => {
    const renamed = 'https://api.github.com/repositories/70107786/issues'
    const { calls, fetchImpl } = redirecting({ [ISSUES]: renamed }, 307)

    const issue = await github(fetchImpl).create({ title: 'flaky', body: 'why', labels: [] })

    expect(issue.externalId).toBe('7')
    expect(calls.map(({ url }) => url)).toEqual([ISSUES, renamed])
    expect(calls[1]?.init).toEqual(calls[0]?.init)
    expect(calls[1]?.init).toMatchObject({ method: 'POST', redirect: 'manual' })
  })

  it.each([301, 302, 307, 308])('reads from there too, after a %i', async (status) => {
    const { calls, fetchImpl } = redirecting(
      { [`${ISSUES}/7`]: '/repositories/70107786/issues/7' },
      status,
    )

    expect(await github(fetchImpl).find('7')).toMatchObject({ externalId: '7' })
    expect(calls[1]?.url).toBe('https://api.github.com/repositories/70107786/issues/7')
  })

  it.each([
    ['GitHub', `${ISSUES}/7`, (fetchImpl: typeof fetch) => github(fetchImpl)],
    ['GitLab', `${PROJECT}/issues/7`, (fetchImpl: typeof fetch) => gitlabWith(fetchImpl)],
  ])('keeps the token of %s to its server, and says so', async (_name, url, trackerOf) => {
    for (const location of ['https://login.example.com/x', url.replace('https:', 'http:')]) {
      const { calls, fetchImpl } = redirecting({ [url]: location }, 307)

      await expect(trackerOf(fetchImpl).find('7')).rejects.toThrow(
        `307, the server sends to ${new URL(location).origin}, and the token is not sent`,
      )
      expect(calls).toHaveLength(1)
    }
  })

  it('stops after three', async () => {
    const { calls, fetchImpl } = redirecting({ [`${ISSUES}/7`]: `${ISSUES}/7` }, 301)

    await expect(github(fetchImpl).find('7')).rejects.toThrow('301, more than 3 redirects')
    expect(calls).toHaveLength(4)
  })
})

describe('createTrackerFor', () => {
  it('picks GitLab from the prefix and GitHub otherwise', () => {
    expect(createTrackerFor({ repository: 'gitlab:acme/web', token: 't' }).name).toBe('gitlab')
    expect(createTrackerFor({ repository: 'acme/web', token: 't' }).name).toBe('github')
  })

  it('takes a self-managed host from the environment', async () => {
    const { calls, fetchImpl } = fakeFetch()
    const tracker = createTrackerFor({
      repository: 'gitlab:acme/web',
      token: 't',
      env: { FLAKEMETRY_TRACKER_GITLAB_URL: 'https://gitlab.acme.com/' },
      fetchImpl,
    })
    await tracker.comment('1', 'x')
    expect(calls[0]?.url).toBe('https://gitlab.acme.com/api/v4/projects/acme%2Fweb/issues/1/notes')
  })

  it('cannot be pointed at another host from the project, because the token belongs to the instance', () => {
    expect(isValidRepository('gitlab:https://evil.example/acme/web')).toBe(false)
    expect(isValidRepository('gitlab:evil.example:8080/acme')).toBe(false)
    expect(() =>
      createTrackerFor({ repository: 'gitlab:https://evil.example/acme/web', token: 't' }),
    ).toThrow(/group\/name/)
  })
})

describe('isValidRepository', () => {
  it.each([
    ['acme/web', true],
    ['gitlab:acme/web', true],
    ['gitlab:acme/platform/web', true],
    ['acme', false],
    ['acme/web/extra', false],
    ['gitlab:acme', false],
    ['', false],
  ])('%s is %s', (value, expected) => {
    expect(isValidRepository(value)).toBe(expected)
  })
})

describe('the GitHub tracker', () => {
  it('still refuses a GitLab path', () => {
    expect(() => createGithubTracker({ repository: 'gitlab:a/b', token: 't' })).toThrow(/owner/)
  })
})
