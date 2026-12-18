import { NextResponse } from 'next/server'

import { contentSecurityPolicy } from './lib/content-security-policy'

const policy = contentSecurityPolicy(process.env)

export const proxy = (): NextResponse => {
  const response = NextResponse.next()
  response.headers.set('Content-Security-Policy', policy)
  return response
}
