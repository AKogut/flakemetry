import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import https, { type RequestOptions } from 'node:https'
import type { AddressInfo, LookupFunction } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TLSSocket } from 'node:tls'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Address } from '../connection'
import { type Lookup, postToPublicUrl } from '../outbound'

const HOST = 'hooks.example.com'
const CHECKED: Address[] = [{ address: '93.184.216.34', family: 4 }]
const HERE: Address[] = [{ address: '127.0.0.1', family: 4 }]

interface Received {
  host: string | undefined
  servername: string | false | null
  userAgent: string | undefined
  body: string
}

const makeCertificate = (): { key: string; cert: string } => {
  const folder = mkdtempSync(join(tmpdir(), 'flakemetry-notify-'))
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')]
  try {
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'],
        ...['-subj', `/CN=${HOST}`, '-addext', `subjectAltName=DNS:${HOST}`],
        ...['-keyout', key, '-out', cert],
      ],
      { stdio: 'ignore' },
    )
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') }
  } finally {
    rmSync(folder, { recursive: true })
  }
}

describe('a request to a checked address', () => {
  const realRequest = https.request
  const received: Received[] = []
  const connectedTo: Address[] = []
  let answer: Parameters<typeof https.createServer>[1]
  let server: https.Server
  let cert = ''
  let port = 0

  beforeAll(async () => {
    const certificate = makeCertificate()
    cert = certificate.cert
    server = https.createServer(certificate, (request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        const { host, 'user-agent': userAgent } = request.headers
        const { servername } = request.socket as TLSSocket
        received.push({ host, servername: servername ?? null, userAgent, body })
        answer!(request, response)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })

  afterAll(() => {
    server.closeAllConnections()
    server.close()
  })

  beforeEach(() => {
    received.length = 0
    connectedTo.length = 0
    answer = (_request, response) => response.end('ok')
    const requestToThisMachine = (
      url: string,
      options: RequestOptions,
      onAnswer: Parameters<typeof realRequest>[2],
    ) => {
      const toThisMachine: LookupFunction = (hostname, lookupOptions, done) =>
        options.lookup!(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
          connectedTo.push(...(addresses as Address[]))
          if (lookupOptions.all) done(error, HERE)
          else done(error, HERE[0]!.address, HERE[0]!.family)
        })
      return realRequest(url, { ...options, ca: cert, lookup: toThisMachine }, onAnswer)
    }
    vi.spyOn(https, 'request').mockImplementation(
      requestToThisMachine as unknown as typeof https.request,
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const send = (options: { host?: string; lookup?: Lookup; timeoutMs?: number } = {}) =>
    postToPublicUrl({
      url: `https://${options.host ?? HOST}:${port}/x`,
      body: '{"a":"б"}',
      lookup: options.lookup ?? (async () => CHECKED),
      timeoutMs: options.timeoutMs,
    })

  it('asks for the name once, however the answer changes afterwards', async () => {
    const lookup = vi.fn<Lookup>().mockResolvedValueOnce(CHECKED).mockResolvedValue(HERE)

    expect(await send({ lookup })).toEqual({ ok: true, status: 200 })

    expect(lookup.mock.calls).toEqual([[HOST]])
    expect(connectedTo).toEqual(CHECKED)
  })

  it('still names the host, in the header and in the handshake', async () => {
    await send()

    expect(received).toEqual([
      {
        host: `${HOST}:${port}`,
        servername: HOST,
        userAgent: 'flakemetry-webhook/1',
        body: '{"a":"б"}',
      },
    ])
  })

  it('refuses a certificate of another host, and does not say so on the page', async () => {
    const delivery = await send({ host: 'other.example.com' })

    expect(delivery).toEqual({
      ok: false,
      error: expect.stringContaining('altnames'),
      reason: 'the connection failed',
    })
    expect(received).toEqual([])
  })

  it('does not go where a redirect leads', async () => {
    answer = (_request, response) => response.writeHead(302, { location: '/y' }).end()

    expect(await send()).toMatchObject({ ok: false, status: 302 })
    expect(received).toHaveLength(1)
  })

  it('reads only the start of a long answer, and closes the connection', async () => {
    const closed = new Promise<void>((resolve) => {
      answer = (_request, response) => {
        response.on('close', resolve)
        response.writeHead(500)
        const write = (): void => {
          while (!response.destroyed && response.write('a'.repeat(65_536)));
        }
        response.on('drain', write)
        write()
      }
    })

    expect(await send()).toMatchObject({ ok: false, status: 500, error: 'a'.repeat(200) })
    await closed
  })

  it.each([
    [204, { ok: true, status: 204 }],
    [304, { ok: false, status: 304 }],
    [999, { ok: false, reason: 'the connection failed' }],
  ])('takes the status %i', async (status, delivery) => {
    answer = (_request, response) => response.writeHead(status).end()

    expect(await send()).toMatchObject(delivery)
  })

  it('names the error in the log when no address of the host answers', async () => {
    vi.mocked(https.request).mockImplementation(((
      url: string,
      options: RequestOptions,
      onAnswer: Parameters<typeof realRequest>[2],
    ) => {
      const nobodyThere: LookupFunction = (_hostname, _options, done) =>
        done(null, [...HERE, { address: '::1', family: 6 }])
      const closed = url.replace(`:${port}`, ':1')
      return realRequest(closed, { ...options, lookup: nobodyThere }, onAnswer)
    }) as unknown as typeof https.request)

    expect(await send()).toEqual({
      ok: false,
      error: expect.stringContaining('ECONNREFUSED'),
      reason: 'the connection failed',
    })
  })

  it('counts a name server that does not answer into the time limit', async () => {
    const lookup: Lookup = () => new Promise(() => undefined)

    expect(await send({ lookup, timeoutMs: 20 })).toEqual({
      ok: false,
      error: 'timed out',
      reason: 'no answer within 0.02 seconds',
    })
    expect(https.request).not.toHaveBeenCalled()
  })

  it('gives up on a receiver that takes the request and says nothing', async () => {
    answer = () => undefined

    expect(await send({ timeoutMs: 300 })).toMatchObject({ ok: false, error: 'timed out' })
    expect(received).toHaveLength(1)
  })
})
