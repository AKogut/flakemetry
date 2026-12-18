export type Env = Record<string, string | undefined>

const LOCAL_API_URL = 'http://localhost:4000'

const withoutTrailingSlashes = (address: string): string => address.replace(/\/+$/, '')

const httpUrl = (value: string | undefined): URL | null => {
  const address = value?.trim()
  if (!address || !URL.canParse(address)) return null
  const url = new URL(address)
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
}

export const publicApiUrl = (env: Env): string =>
  withoutTrailingSlashes(env.FLAKEMETRY_PUBLIC_API_URL?.trim() || LOCAL_API_URL)

export const publicDashboardUrl = (env: Env, requestHeaders: Headers): string => {
  const configured = httpUrl(env.FLAKEMETRY_DASHBOARD_URL)
  if (configured) return withoutTrailingSlashes(configured.href)

  const signInAddress = httpUrl(env.AUTH_URL)
  if (signInAddress) return signInAddress.origin

  const firstOf = (name: string): string | undefined =>
    requestHeaders.get(name)?.split(',')[0]?.trim()
  const host = firstOf('x-forwarded-host') || firstOf('host')
  return `${firstOf('x-forwarded-proto') || 'http'}://${host}`
}

const storeOrigins = (env: Env): string[] => {
  const endpoint = httpUrl(env.FLAKEMETRY_S3_PUBLIC_ENDPOINT || env.FLAKEMETRY_S3_ENDPOINT)
  if (!endpoint) return []
  const bucket = env.FLAKEMETRY_S3_BUCKET
  const bucketInHost = Boolean(
    env.FLAKEMETRY_S3_FORCE_PATH_STYLE && env.FLAKEMETRY_S3_FORCE_PATH_STYLE !== 'true',
  )
  return bucket && bucketInHost
    ? [endpoint.origin, `${endpoint.protocol}//${bucket}.${endpoint.host}`]
    : [endpoint.origin]
}

export const imageOrigins = (env: Env): string[] => {
  const api = httpUrl(publicApiUrl(env))
  return [...new Set([...storeOrigins(env), ...(api ? [api.origin] : [])])]
}
