import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'

import { proxy } from '@/proxy'

const pathSeenByThePage = (address: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(address, { headers })).headers.get('x-middleware-request-x-flakemetry-path')

describe('the path a page is told', () => {
  it('is the one of the request, with its query', () => {
    expect(pathSeenByThePage('http://localhost:3000/projects/1/runs?branch=main')).toBe(
      '/projects/1/runs?branch=main',
    )
  })

  it('cannot be set by the client', () => {
    expect(
      pathSeenByThePage('http://localhost:3000/usage', { 'x-flakemetry-path': '/elsewhere' }),
    ).toBe('/usage')
  })

  it('does not replace the content security policy or the other headers', () => {
    const answer = proxy(
      new NextRequest('http://localhost:3000/usage', { headers: { cookie: 'a=b' } }),
    )

    expect(answer.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(answer.headers.get('x-middleware-request-cookie')).toBe('a=b')
  })
})
