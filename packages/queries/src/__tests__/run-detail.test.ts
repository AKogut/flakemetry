import { describe, expect, it } from 'vitest'

import { ciRunUrl, storedRunCounts } from '../runs'

const onGithub = { ciProvider: 'github_actions' as const, ciRunId: '46455293884' }
const RUN_URL = 'https://github.com/AKogut/flakemetry/actions/runs/46455293884'

describe('ciRunUrl', () => {
  it('links a GitHub Actions run of a project with a GitHub repository', () => {
    expect(ciRunUrl(onGithub, 'AKogut/flakemetry')).toBe(RUN_URL)
    expect(ciRunUrl(onGithub, ' AKogut/flakemetry ')).toBe(RUN_URL)
  })

  it('reads a repository written as its address', () => {
    expect(ciRunUrl(onGithub, 'https://github.com/AKogut/flakemetry')).toBe(RUN_URL)
    expect(ciRunUrl(onGithub, 'https://github.com/AKogut/flakemetry/')).toBe(RUN_URL)
    expect(ciRunUrl(onGithub, 'https://github.com/AKogut/flakemetry.git')).toBe(RUN_URL)
  })

  it('links nothing it cannot address for certain', () => {
    expect(ciRunUrl(onGithub, null)).toBeNull()
    expect(ciRunUrl(onGithub, 'gitlab:acme/web')).toBeNull()
    expect(ciRunUrl({ ...onGithub, ciProvider: 'gitlab_ci' }, 'acme/web')).toBeNull()
    expect(ciRunUrl({ ...onGithub, ciRunId: null }, 'acme/web')).toBeNull()
    expect(ciRunUrl({ ...onGithub, ciRunId: '123/../../settings' }, 'acme/web')).toBeNull()
  })

  it('never builds a link to another host or path', () => {
    expect(ciRunUrl(onGithub, 'https://evil.example/acme/web')).toBeNull()
    expect(ciRunUrl(onGithub, 'acme/web/../../evil')).toBeNull()
    expect(ciRunUrl(onGithub, 'javascript:alert(1)//a/b')).toBeNull()
    expect(ciRunUrl(onGithub, 'acme/web?x=1')).toBeNull()
  })
})

describe('storedRunCounts', () => {
  it('adds up the four counts a run stores into its total', () => {
    expect(
      storedRunCounts({ passedCount: 61, failedCount: 4, skippedCount: 1, flakyCount: 2 }),
    ).toEqual({ total: 68, passed: 61, failed: 4, skipped: 1, flaky: 2 })
  })
})
