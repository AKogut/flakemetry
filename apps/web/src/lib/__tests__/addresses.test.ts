import { resolveObjectStore } from '@flakemetry/storage'
import { describe, expect, it } from 'vitest'

import { type Env, imageOrigins, publicApiUrl, publicDashboardUrl } from '../addresses'
import { contentSecurityPolicy } from '../content-security-policy'

const store = {
  FLAKEMETRY_S3_BUCKET: 'artifacts',
  FLAKEMETRY_S3_ACCESS_KEY_ID: 'key',
  FLAKEMETRY_S3_SECRET_ACCESS_KEY: 'secret',
}

const allowedImages = (env: Env): string[] =>
  contentSecurityPolicy(env)
    .split('; ')
    .find((directive) => directive.startsWith('img-src '))!
    .split(' ')
    .slice(1)

describe('the images the policy allows', () => {
  it.each([
    ['the public address', { FLAKEMETRY_S3_PUBLIC_ENDPOINT: 'http://localhost:9000' }],
    [
      'the public address over the internal one',
      {
        FLAKEMETRY_S3_ENDPOINT: 'http://minio:9000',
        FLAKEMETRY_S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
      },
    ],
    [
      'the internal address when the public one is empty',
      { FLAKEMETRY_S3_ENDPOINT: 'http://10.0.0.5:9000', FLAKEMETRY_S3_PUBLIC_ENDPOINT: '' },
    ],
    ['an address with a slash at the end', { FLAKEMETRY_S3_ENDPOINT: 'http://localhost:9000/' }],
    ['an address with a path', { FLAKEMETRY_S3_ENDPOINT: 'http://files.lan/store/' }],
    [
      'a bucket in the host name',
      {
        FLAKEMETRY_S3_ENDPOINT: 'http://files.lan:9000',
        FLAKEMETRY_S3_FORCE_PATH_STYLE: 'false',
      },
    ],
  ])('cover where the store signs a download for %s', async (_, addresses) => {
    const env = { ...store, ...addresses }
    const signed = await resolveObjectStore(env)!.presignDownload('run/screenshot.png')

    expect(allowedImages(env)).toContain(new URL(signed).origin)
  })

  it('leave the internal address of the store out when there is a public one', () => {
    expect(
      imageOrigins({
        ...store,
        FLAKEMETRY_S3_ENDPOINT: 'http://minio:9000',
        FLAKEMETRY_S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
      }),
    ).not.toContain('http://minio:9000')
  })

  it.each([
    [undefined, 'http://localhost:4000'],
    ['', 'http://localhost:4000'],
    ['http://10.0.0.5:4000/', 'http://10.0.0.5:4000'],
    ['http://tests.lan/api/', 'http://tests.lan'],
  ])('cover the api at %s', (address, origin) => {
    expect(allowedImages({ FLAKEMETRY_PUBLIC_API_URL: address })).toContain(origin)
  })

  it('skip an address that is not one of the web', () => {
    expect(
      imageOrigins({
        ...store,
        FLAKEMETRY_S3_ENDPOINT: 'minio:9000',
        FLAKEMETRY_PUBLIC_API_URL: 'not an address',
      }),
    ).toEqual([])
  })
})

describe('publicApiUrl', () => {
  it('keeps the path and drops the slashes at the end', () => {
    expect(publicApiUrl({ FLAKEMETRY_PUBLIC_API_URL: 'https://tests.example.com/api//' })).toBe(
      'https://tests.example.com/api',
    )
  })
})

describe('publicDashboardUrl', () => {
  const request = new Headers({
    host: 'web:3000',
    'x-forwarded-host': '192.168.1.5:3000',
    'x-forwarded-proto': 'http',
  })

  it.each([
    ['https://tests.example.com', 'https://tests.example.com'],
    ['https://example.com/flakemetry/', 'https://example.com/flakemetry'],
  ])('is the configured address %s', (address, expected) => {
    expect(
      publicDashboardUrl(
        { FLAKEMETRY_DASHBOARD_URL: address, AUTH_URL: 'https://sign-in.example.com' },
        request,
      ),
    ).toBe(expected)
  })

  it('is the origin people sign in on when no address is configured', () => {
    expect(
      publicDashboardUrl(
        { FLAKEMETRY_DASHBOARD_URL: '', AUTH_URL: 'https://tests.example.com/api/auth' },
        request,
      ),
    ).toBe('https://tests.example.com')
  })

  it('is the address of the request when nothing is configured', () => {
    expect(publicDashboardUrl({}, request)).toBe('http://192.168.1.5:3000')
    expect(publicDashboardUrl({}, new Headers({ host: 'localhost:3000' }))).toBe(
      'http://localhost:3000',
    )
  })
})
