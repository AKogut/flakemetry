import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import { describe, expect, it } from 'vitest'

import {
  pageFileFor,
  parsePage,
  pointsAtApp,
  refusedElements,
  relativeLink,
  selectedExecutionOf,
  testCaseIdOf,
  unlink,
  withoutLiveControls,
  writePage,
} from '../lib/site.mjs'

const BASE = '/projects/11111111-1111-4111-8111-111111111111'
const TEST = '22222222-2222-4222-8222-222222222222'
const EXECUTION = '33333333-3333-4333-8333-333333333333'
const RECENT_RUN = '44444444-4444-4444-8444-444444444444'
const OLDER_RUN = '55555555-5555-4555-8555-555555555555'
const file = (path) =>
  pageFileFor(new URL(path, 'http://x'), BASE, 'mobile', new Map([[TEST, 'abcdef']]))

describe('pageFileFor', () => {
  it('maps the read pages', () => {
    expect(file(BASE)).toBe('mobile/overview.html')
    expect(file(`${BASE}?days=7`)).toBeNull()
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

describe('writePage', () => {
  it('writes the page it read, with its doctype and the markup inside <noscript>', () => {
    const html =
      '<!DOCTYPE html><html lang="en"><head><title>a</title></head><body><noscript><p>b &amp; c</p></noscript><svg viewBox="0 0 1 1"><path d="M0 0"></path></svg></body></html>'
    expect(writePage(parsePage(html))).toBe(html)
  })
})

describe('parsePage', () => {
  it('lets a page whose elements have an id go once nothing refers to it', async () => {
    setFlagsFromString('--expose-gc')
    const collectGarbage = runInNewContext('gc')
    const pages = Array.from(
      { length: 5 },
      () => new WeakRef(parsePage('<p id="execution-1">One page</p>')),
    )
    const pagesInMemory = () => {
      collectGarbage()
      return pages.filter((page) => page.deref()).length
    }

    await expect.poll(pagesInMemory, { timeout: 4_000 }).toBe(0)
  })
})

describe('refusedElements', () => {
  const refused = (html) => refusedElements(parsePage(html))

  it.each([
    ['<p>text<script src="a.js"></script></p>', ['script']],
    ['<svg><SCRIPT>alert(1)</SCRIPT></svg>', ['script']],
    ['<form action="/projects"><button>Go</button></form>', ['form']],
    ['<noscript><form></form></noscript>', ['form']],
    ['<template><script></script><form></form></template>', ['script', 'form']],
  ])('finds the element in %s', (html, elements) => {
    expect(refused(html)).toEqual(elements)
  })

  it.each([
    '<a title="adds a task called <script>alert(1)</script>">2 passed</a>',
    '<svg aria-label="Checkout <form action=&quot;/pay&quot;> fail rate trend"></svg>',
    '<td>&lt;script&gt;alert(1)&lt;/script&gt; and &lt;form&gt;</td>',
  ])('leaves markup in a name alone in %s', (html) => {
    expect(refused(html)).toEqual([])
  })
})

describe('pointsAtApp', () => {
  const WEB = 'http://localhost:3000'
  const points = (html) => pointsAtApp(parsePage(html), WEB)

  it.each([
    '<a href="/sign-in">Sign in</a>',
    '<a href="/sign-in?callbackUrl=%2Fprojects">Sign in</a>',
    '<a href="http://localhost:3000/projects">Projects</a>',
    '<a href="https://example.com/?next=http://localhost:3000/">Next</a>',
    '<img src="http://localhost:3000/icon.svg">',
    '<img srcset="http://localhost:3000/a.png 1x, http://localhost:3000/b.png 2x">',
    '<button formaction="/sign-in">Sign in</button>',
    '<meta http-equiv="refresh" content="0;url=/sign-in">',
  ])('finds the address in %s', (html) => {
    expect(points(html)).toBe(true)
  })

  it.each([
    '<td>apps/web/src/lib/__tests__/sign-in-errors.test.ts</td>',
    '<a href="../tests/abc.html">never reads text from the address on /sign-in</a>',
    '<svg aria-label="src/app/sign-in/page.test.ts fail rate trend"></svg>',
    '<pre>net::ERR_CONNECTION_REFUSED at http://localhost:3000/cart</pre>',
    '<a href="https://github.com/o/r/blob/main/src/app/sign-in/page.tsx">Source</a>',
  ])('leaves the name of a test or a file alone in %s', (html) => {
    expect(points(html)).toBe(false)
  })
})

describe('withoutLiveControls', () => {
  it('takes out what needs a script and lets the keyboard reach every column', () => {
    const page = parsePage(
      '<div data-live="">Theme</div><a class="column" tabindex="-1" href="#a">1</a><td tabindex="-1">2</td>',
    )
    withoutLiveControls(page)

    expect(page.body.innerHTML).toBe('<a class="column" tabindex="0" href="#a">1</a>2')
  })
})

describe('unlink', () => {
  const unlinked = (html) => {
    const page = parsePage(html)
    unlink(page.querySelector('a'))
    return page.body.innerHTML
  }

  it('leaves the text of a link', () => {
    expect(unlinked('<a class="btn" href="/runs">Next <b>page</b></a>')).toBe(
      '<span>Next <b>page</b></span>',
    )
  })

  it('leaves a column of a chart its place, its name and its stop for the keyboard', () => {
    expect(
      unlinked('<a class="column" tabindex="0" aria-label="passed" style="--a:1" href="/r">1</a>'),
    ).toBe(
      '<span role="img" class="column" style="--a:1" aria-label="passed" tabindex="0">1</span>',
    )
  })
})
