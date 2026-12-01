import { describe, expect, it } from 'vitest'

import { pageFileFor, relativeLink, selectedExecutionOf, testCaseIdOf } from '../lib/site.mjs'

const BASE = '/projects/11111111-1111-4111-8111-111111111111'
const TEST = '22222222-2222-4222-8222-222222222222'
const EXECUTION = '33333333-3333-4333-8333-333333333333'
const RECENT_RUN = '44444444-4444-4444-8444-444444444444'
const OLDER_RUN = '55555555-5555-4555-8555-555555555555'
const file = (path) =>
  pageFileFor(new URL(path, 'http://x'), BASE, 'mobile', new Map([[TEST, 'abcdef']]))

describe('pageFileFor', () => {
  it('maps the read pages', () => {
    expect(file(`${BASE}/flaky`)).toBe('mobile/flaky.html')
    expect(file(`${BASE}/test-cases`)).toBe('mobile/test-cases.html')
    expect(file(`${BASE}/flaky?filter=rising`)).toBe('mobile/flaky-rising.html')
    expect(file(`${BASE}/runs?cursor=abcdefgh1234`)).toBe('mobile/runs-abcdefgh.html')
    expect(file(`${BASE}/tests/${TEST}`)).toBe('mobile/tests/abcdef.html')
    expect(file(`${BASE}/tests/${TEST}/executions/${EXECUTION}`)).toBe(
      'mobile/tests/abcdef-33333333.html',
    )
  })

  it('leaves out anything a static page cannot serve', () => {
    expect(file(`${BASE}/settings/policy`)).toBeNull()
    expect(file(`${BASE}/runs?branch=main`)).toBeNull()
    expect(file(`${BASE}/tests/${TEST}?execution=${EXECUTION}`)).toBeNull()
    expect(file(`${BASE}/flaky?owner=someone`)).toBeNull()
    expect(file(`${BASE}/test-cases?variant=ios`)).toBeNull()
    expect(file('/projects')).toBeNull()
    expect(file('/sign-in')).toBeNull()
  })
})

describe('run pages', () => {
  const runFile = (path) =>
    pageFileFor(new URL(path, 'http://x'), BASE, 'mobile', new Map(), {
      runPages: new Set([RECENT_RUN]),
    })

  it('maps a recent run to a page of its own', () => {
    expect(runFile(`${BASE}/runs/${RECENT_RUN}`)).toBe('mobile/runs/44444444.html')
  })

  it('gives an older run no page, so its row and links stay text', () => {
    expect(runFile(`${BASE}/runs/${OLDER_RUN}`)).toBeNull()
    expect(file(`${BASE}/runs/${RECENT_RUN}`)).toBeNull()
    expect(runFile(`${BASE}/runs/${RECENT_RUN}?tab=passed`)).toBeNull()
  })

  it('keeps the list and its pages where they were', () => {
    expect(runFile(`${BASE}/runs`)).toBe('mobile/runs.html')
    expect(runFile(`${BASE}/runs?cursor=${OLDER_RUN}`)).toBe('mobile/runs-55555555.html')
  })
})

describe('selectedExecutionOf', () => {
  const selected = (path) => selectedExecutionOf(new URL(path, 'http://x'), BASE)

  it('turns a test opened at one execution into that test and the row of the execution', () => {
    expect(selected(`${BASE}/tests/${TEST}?execution=${EXECUTION}`)).toEqual({
      testPath: `${BASE}/tests/${TEST}`,
      anchor: `execution-${EXECUTION}`,
    })
  })

  it('leaves alone anything else', () => {
    expect(selected(`${BASE}/tests/${TEST}`)).toBeNull()
    expect(selected(`${BASE}/tests/${TEST}?execution=${EXECUTION}&split=1`)).toBeNull()
    expect(selected(`${BASE}/tests/${TEST}?execution=%22%3E%3Cb%3E`)).toBeNull()
    expect(selected(`/projects/other/tests/${TEST}?execution=${EXECUTION}`)).toBeNull()
  })
})

describe('relativeLink', () => {
  it('walks up and across directories', () => {
    expect(relativeLink('mobile/tests/a.html', 'mobile/flaky.html')).toBe('../flaky.html')
    expect(relativeLink('mobile/flaky.html', 'mobile/tests/a.html')).toBe('tests/a.html')
    expect(relativeLink('mobile/tests/a.html', 'assets/style.css')).toBe('../../assets/style.css')
    expect(relativeLink('index.html', 'mobile/flaky.html')).toBe('mobile/flaky.html')
  })
})

describe('testCaseIdOf', () => {
  it('reads one id from the naming of every runner', () => {
    expect(testCaseIdOf('TC-AUTH-001 — Successful login')).toBe('TC-AUTH-001')
    expect(testCaseIdOf('test_TC_AUTH_001_validLogin')).toBe('TC-AUTH-001')
    expect(testCaseIdOf('TC_AUTH_001_successfulLogin')).toBe('TC-AUTH-001')
    expect(testCaseIdOf('something else')).toBeNull()
  })
})
