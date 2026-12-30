import { type NextRequest, NextResponse } from 'next/server'

import { contentSecurityPolicy } from './lib/content-security-policy'
import { OPEN_PATH_HEADER } from './lib/next-path'

const policy = contentSecurityPolicy(process.env)

export const proxy = (request: NextRequest): NextResponse => {
  const headers = new Headers(request.headers)
  headers.set(OPEN_PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('Content-Security-Policy', policy)
  return response
}
