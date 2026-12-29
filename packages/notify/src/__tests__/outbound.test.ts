import { describe, expect, it, vi } from 'vitest'

import {
  deliverWebhook,
  DELIVERY_HEADER,
  EVENT_HEADER,
  generateWebhookSecret,
  type Lookup,
  publicAddressesOf,
  SIGNATURE_HEADER,
  signWebhook,
  verifyWebhook,
} from '../outbound'

const SECRET = 'whsec_test'
const publicLookup: Lookup = async () => [{ address: '93.184.216.34', family: 4 }]

const okFetch = () =>
  vi.fn(async () => new Response('', { status: 200 })) as unknown as typeof fetch

const base = {
  url: 'https://hooks.example.com/x',
  secret: SECRET,
  event: 'flaky.detected',
  payload: { a: 1 },
  deliveryId: 'd1',
  lookup: publicLookup,
}

describe('signing', () => {
  it('binds the timestamp into the signature', () => {
    // A signature over the body alone can be replayed forever; with the timestamp inside it,
    // a receiver that checks the age gets replay protection.
    expect(signWebhook(SECRET, 1, 'body')).not.toBe(signWebhook(SECRET, 2, 'body'))
  })

  it('changes when the body changes', () => {
    expect(signWebhook(SECRET, 1, 'a')).not.toBe(signWebhook(SECRET, 1, 'b'))
  })

  it('verifies a genuine signature and rejects a forged one', () => {
    const signature = signWebhook(SECRET, 10, 'body')

    expect(verifyWebhook(SECRET, 10, 'body', signature)).toBe(true)
    expect(verifyWebhook('whsec_other', 10, 'body', signature)).toBe(false)
    expect(verifyWebhook(SECRET, 11, 'body', signature)).toBe(false)
    expect(verifyWebhook(SECRET, 10, 'body', 'short')).toBe(false)
  })

  it('generates secrets that differ', () => {
    expect(generateWebhookSecret()).not.toBe(generateWebhookSecret())
    expect(generateWebhookSecret().length).toBeGreaterThan(40)
  })
})

describe('publicAddressesOf', () => {
  it('rejects a public name that resolves to link-local', async () => {
    // The standard way a webhook feature becomes an SSRF: the hostname looks fine, the
    // address is the cloud metadata service.
    const lookup: Lookup = async () => [{ address: '169.254.169.254', family: 4 }]

    expect(await publicAddressesOf('metadata.evil.test', lookup)).toEqual([])
  })

  it('rejects when any answer is private, not only the first', async () => {
    const lookup: Lookup = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]

    // Otherwise which address gets used is a coin toss.
    expect(await publicAddressesOf('split.evil.test', lookup)).toEqual([])
  })

  it('rejects private ipv6 and mapped ipv4', async () => {
    expect(await publicAddressesOf('a', async () => [{ address: '::1', family: 6 }])).toEqual([])
    expect(await publicAddressesOf('a', async () => [{ address: 'fd00::1', family: 6 }])).toEqual(
      [],
    )
    expect(
      await publicAddressesOf('a', async () => [{ address: '::ffff:127.0.0.1', family: 6 }]),
    ).toEqual([])
  })

  it.each([
    'fc00::1',
    'fe80::1',
    'feb0::1',
    'fe80::1%en0',
    '::ffff:a9fe:a9fe',
    '::ffff:10.0.0.1',
    '64:ff9b::a9fe:a9fe',
    '192.0.0.8',
    '192.0.2.1',
    '198.18.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    'ff02::1',
    '2001:db8::1',
    '2002:7f00:1::1',
    '64:ff9b:1::7f00:1',
    '100::1',
    '::ffff:198.18.0.1',
    'not an address',
  ])('rejects a name that resolves to %s', async (address) => {
    const lookup: Lookup = async () => [{ address, family: address.includes(':') ? 6 : 4 }]

    expect(await publicAddressesOf('fd.acme.com', lookup)).toEqual([])
  })

  it('accepts a public ipv6 address', async () => {
    const addresses = [
      { address: '2606:4700:4700::1111', family: 6 },
      { address: '::ffff:8.8.8.8', family: 6 },
      { address: '64:ff9b::808:808', family: 6 },
    ]

    expect(await publicAddressesOf('fd.acme.com', async () => addresses)).toEqual(addresses)
  })

  it('reads an address written into the url without asking a name server', async () => {
    expect(await publicAddressesOf('[2606:4700:4700::1111]')).toEqual([
      { address: '2606:4700:4700::1111', family: 6 },
    ])
    expect(await publicAddressesOf('[fd00::1]')).toEqual([])
  })

  it('rejects a name that does not resolve at all', async () => {
    expect(await publicAddressesOf('a', async () => [])).toEqual([])
    expect(
      await publicAddressesOf('a', async () => {
        throw new Error('ENOTFOUND')
      }),
    ).toEqual([])
  })

  it('accepts a public address', async () => {
    expect(await publicAddressesOf('example.com', publicLookup)).toEqual([
      { address: '93.184.216.34', family: 4 },
    ])
  })
})

describe('deliverWebhook', () => {
  it('signs the request and names the event', async () => {
    const fetchImpl = okFetch()

    await deliverWebhook({ ...base, fetchImpl, now: () => 1_000_000 })

    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
    const headers = init.headers as Record<string, string>
    expect(headers[EVENT_HEADER]).toBe('flaky.detected')
    expect(headers[DELIVERY_HEADER]).toBe('d1')
    expect(headers[SIGNATURE_HEADER]).toMatch(/^t=1000,v1=[0-9a-f]{64}$/)
  })

  it('sends an id with letters that no header can hold', async () => {
    const sent: Headers[] = []
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers))
      return new Response('', { status: 200 })
    }) as unknown as typeof fetch

    const result = await deliverWebhook({ ...base, fetchImpl, deliveryId: 'c1:Кошик 100%\n🛒' })

    expect(result).toEqual({ ok: true, status: 200 })
    expect(sent[0]?.get(DELIVERY_HEADER)).toBe(
      'c1:%D0%9A%D0%BE%D1%88%D0%B8%D0%BA 100%%0A%F0%9F%9B%92',
    )
  })

  it('produces a signature the receiver can verify over what was sent', async () => {
    const fetchImpl = okFetch()

    await deliverWebhook({ ...base, fetchImpl, now: () => 5_000 })

    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
    const headers = init.headers as Record<string, string>
    const signature = headers[SIGNATURE_HEADER]!.split('v1=')[1]!
    expect(verifyWebhook(SECRET, 5, init.body as string, signature)).toBe(true)
  })

  it('refuses http and private hostnames outright', async () => {
    const fetchImpl = okFetch()

    const insecure = await deliverWebhook({ ...base, url: 'http://example.com/x', fetchImpl })
    const internal = await deliverWebhook({ ...base, url: 'https://localhost/x', fetchImpl })

    expect(insecure.ok).toBe(false)
    expect(internal.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('does not send when the hostname resolves privately', async () => {
    const fetchImpl = okFetch()

    const result = await deliverWebhook({
      ...base,
      fetchImpl,
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('private')
    // The check has to happen before the request, not after it.
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('never follows a redirect', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('', { status: 302, headers: { location: 'http://169.254.169.254/' } }),
    ) as unknown as typeof fetch

    const result = await deliverWebhook({ ...base, fetchImpl })

    // A 302 to the metadata service would defeat every check above.
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(init.redirect).toBe('manual')
    expect(result.ok).toBe(false)
    expect(result.error).toContain('redirect')
  })

  it('reports a failure without swallowing the status', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('nope', { status: 500 }),
    ) as unknown as typeof fetch

    const result = await deliverWebhook({ ...base, fetchImpl })

    expect(result).toMatchObject({ ok: false, status: 500 })
  })

  it('truncates whatever the receiver echoes back', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('x'.repeat(10_000), { status: 400 }),
    ) as unknown as typeof fetch

    const result = await deliverWebhook({ ...base, fetchImpl })

    expect(result.error!.length).toBeLessThanOrEqual(200)
  })

  it('gives up on a receiver that never answers', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    ) as unknown as typeof fetch

    const result = await deliverWebhook({ ...base, fetchImpl, timeoutMs: 10 })

    // A hung receiver must not hold the worker.
    expect(result).toMatchObject({ ok: false, error: 'timed out' })
  })

  it('never puts the secret in what it returns', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(SECRET, { status: 400 }),
    ) as unknown as typeof fetch

    const result = await deliverWebhook({ ...base, fetchImpl })

    expect(JSON.stringify({ ...result, error: undefined })).not.toContain(SECRET)
  })
})

describe('an answer of the receiver', () => {
  const MEGABYTE = new Uint8Array(1024 * 1024).fill(97)

  const endlessAnswer = (status: number) => {
    let sent = 0
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1
        if (sent > 50) controller.close()
        else controller.enqueue(MEGABYTE)
      },
      cancel() {
        cancelled = true
      },
    })
    const fetchImpl = vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch
    return { fetchImpl, sent: () => sent, cancelled: () => cancelled }
  }

  it('is read only as far as the log shows it', async () => {
    const answer = endlessAnswer(500)

    const delivery = await deliverWebhook({ ...base, fetchImpl: answer.fetchImpl })

    expect(delivery).toMatchObject({ ok: false, status: 500, error: 'a'.repeat(200) })
    await vi.waitFor(() => expect(answer.cancelled()).toBe(true))
    expect(answer.sent()).toBeLessThan(5)
  })

  it.each([200, 302])('is not read at all after a %i', async (status) => {
    const answer = endlessAnswer(status)

    await deliverWebhook({ ...base, fetchImpl: answer.fetchImpl })

    await vi.waitFor(() => expect(answer.cancelled()).toBe(true))
    expect(answer.sent()).toBeLessThan(5)
  })

  it('is still an answer when the connection breaks in the middle of it', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('bad request: é'))
      },
      pull(controller) {
        controller.error(new Error('reset'))
      },
    })
    const fetchImpl = (async () => new Response(body, { status: 400 })) as unknown as typeof fetch

    const delivery = await deliverWebhook({ ...base, fetchImpl })

    expect(delivery).toMatchObject({ ok: false, status: 400 })
  })
})
