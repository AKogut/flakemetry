import { type Env, imageOrigins } from './addresses'

export const contentSecurityPolicy = (env: Env): string =>
  [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    ["img-src 'self' data: https:", ...imageOrigins(env)].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline'",
    "connect-src 'self'",
  ].join('; ')
