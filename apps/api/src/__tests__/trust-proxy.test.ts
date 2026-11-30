import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { parseTrustProxy } from '../trust-proxy'

describe('FLAKEMETRY_TRUST_PROXY', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['  ', false],
    ['false', false],
    ['FALSE', false],
    ['true', true],
    ['True', true],
    ['127.0.0.1', ['127.0.0.1']],
    ['10.0.0.0/8, 172.16.0.0/12', ['10.0.0.0/8', '172.16.0.0/12']],
    ['uniquelocal', ['uniquelocal']],
    ['loopback,linklocal,uniquelocal', ['loopback', 'linklocal', 'uniquelocal']],
    ['::1,fd00::/8', ['::1', 'fd00::/8']],
  ])('reads %j as %j', (value, expected) => {
    expect(parseTrustProxy(value)).toEqual(expected)
  })

  it.each([
    '1',
    '2',
    'yes',
    '10.0.0.0/33',
    '::/129',
    '10.0.0.0/8/8',
    '10.0.0.0/',
    '300.1.1.1',
    '10.0.0.1,',
    'proxy.internal',
    'caddy',
    '10.0.0.0/255.0.0.0',
  ])('refuses %j and names the variable', (value) => {
    expect(() => parseTrustProxy(value)).toThrow(/FLAKEMETRY_TRUST_PROXY/)
  })

  it('names every entry it refuses', () => {
    expect(() => parseTrustProxy('10.0.0.1,nope,10.0.0.0/40')).toThrow(/"nope", "10\.0\.0\.0\/40"/)
  })

  it('hands Fastify only values it accepts', () => {
    for (const value of ['true', '10.0.0.1', '10.0.0.0/8,fd00::/8', 'loopback,uniquelocal']) {
      expect(() => Fastify({ trustProxy: parseTrustProxy(value) })).not.toThrow()
    }
  })

  it('refuses a hop count because Fastify no longer trusts one', async () => {
    const app = Fastify({ trustProxy: 1 as unknown as boolean })
    app.get('/', async (request) => ({ ip: request.ip }))
    const response = await app.inject({
      url: '/',
      remoteAddress: '10.0.0.1',
      headers: { 'x-forwarded-for': '203.0.113.9' },
    })
    expect(response.json()).toEqual({ ip: '10.0.0.1' })
    await app.close()

    expect(() => parseTrustProxy('1')).toThrow(/hop count/)
  })
})

describe('the api entry point', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it.each(['10.0.0.0/33', '1', 'caddy'])(
    'refuses to start when FLAKEMETRY_TRUST_PROXY is %j',
    async (value) => {
      vi.stubEnv('FLAKEMETRY_TRUST_PROXY', value)
      vi.stubEnv('FLAKEMETRY_SELF_OTEL_ENDPOINT', '')
      vi.stubEnv('PORT', '0')
      vi.stubEnv('HOST', '127.0.0.1')
      const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`process.exit(${code})`)
      })
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

      await expect(import('../index')).rejects.toThrow('process.exit(1)')
      expect(exit).toHaveBeenCalledWith(1)
      expect(stderr).toHaveBeenCalledWith(
        expect.stringMatching(/^api failed to start: FLAKEMETRY_TRUST_PROXY /),
      )
    },
  )
})
