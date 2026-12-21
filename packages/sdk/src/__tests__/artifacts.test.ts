import {
  type ArtifactPresignRequest,
  artifactPresignRequestSchema,
  type ArtifactRef,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACT_NAME_LENGTH,
  MAX_ARTIFACTS_PER_PRESIGN,
  sanitizeObjectKeySegment,
} from '@flakemetry/contracts'
import { describe, expect, it, vi } from 'vitest'

import { describeRefused, uploadArtifacts } from '../artifacts'

const makeFetch = (puts: string[]) =>
  vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/v1/artifacts/presign')) {
      const body = JSON.parse(init.body as string) as {
        artifacts: { executionIndex: number; name: string }[]
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: body.artifacts.map((artifact) => ({
            executionIndex: artifact.executionIndex,
            name: artifact.name,
            key: `org/o/proj/p/run/k/${artifact.executionIndex}/${artifact.name}`,
            uploadUrl: `https://store.local/${artifact.name}`,
          })),
        }),
      } as Response
    }
    puts.push(url)
    return { ok: true, status: 200 } as Response
  }) as unknown as typeof fetch

const readFile = () => new Uint8Array([1, 2, 3, 4])

describe('uploadArtifacts', () => {
  it('presigns, uploads and stamps the ref with key and size', async () => {
    const ref: ArtifactRef = { name: 'shot.png', contentType: 'image/png', path: 'r/shot.png' }
    const puts: string[] = []

    const result = await uploadArtifacts({
      endpoint: 'http://api.local/',
      token: 'fmk_x',
      idempotencyKey: 'k12345678',
      rootDir: '/repo',
      executions: [{ artifacts: [ref] }],
      deps: { fetchImpl: makeFetch(puts), readFile },
    })

    expect(result.uploaded).toBe(1)
    expect(puts).toEqual(['https://store.local/shot.png'])
    expect(ref.key).toBe('org/o/proj/p/run/k/0/shot.png')
    expect(ref.sizeBytes).toBe(4)
  })

  it('skips unsupported content types and already-keyed refs', async () => {
    const refs: ArtifactRef[] = [
      { name: 'evil.exe', contentType: 'application/x-msdownload', path: 'r/evil.exe' },
      { name: 'done.png', contentType: 'image/png', path: 'r/done.png', key: 'already' },
    ]
    const result = await uploadArtifacts({
      endpoint: 'http://api.local',
      token: 'fmk_x',
      idempotencyKey: 'k12345678',
      rootDir: '/repo',
      executions: [{ artifacts: refs }],
      deps: { fetchImpl: makeFetch([]), readFile },
    })
    expect(result.uploaded).toBe(0)
  })

  it('asks for a large run in requests the API accepts', async () => {
    const fetchImpl = makeFetch([])
    const executions = Array.from({ length: MAX_ARTIFACTS_PER_PRESIGN + 1 }, () => ({
      artifacts: [{ name: 'a.png', contentType: 'image/png', path: 'r/a.png' }],
    }))

    const result = await uploadArtifacts({
      endpoint: 'http://api.local',
      token: 'fmk_x',
      idempotencyKey: 'k12345678',
      rootDir: '/repo',
      executions,
      deps: { fetchImpl, readFile },
    })

    const presigns = vi
      .mocked(fetchImpl)
      .mock.calls.filter(([url]) => String(url).endsWith('/v1/artifacts/presign'))
    expect(presigns).toHaveLength(2)
    expect(result).toEqual({ uploaded: MAX_ARTIFACTS_PER_PRESIGN + 1, skipped: 0 })
  })

  it('counts the files it could not send and sends the rest', async () => {
    const result = await uploadArtifacts({
      endpoint: 'http://api.local',
      token: 'fmk_x',
      idempotencyKey: 'k12345678',
      rootDir: '/repo',
      executions: [
        {
          artifacts: [
            { name: 'huge.webm', contentType: 'video/webm', path: 'huge.webm' },
            { name: 'gone.png', contentType: 'image/png', path: 'gone.png' },
            { name: 'a.png', contentType: 'image/png', path: 'a.png' },
          ],
        },
      ],
      deps: {
        fetchImpl: makeFetch([]),
        readFile: (path) => {
          if (path.endsWith('gone.png')) throw new Error('ENOENT')
          return new Uint8Array(path.endsWith('huge.webm') ? MAX_ARTIFACT_BYTES + 1 : 4)
        },
      },
    })

    expect(result).toEqual({ uploaded: 1, skipped: 2 })
  })

  it('stores an artifact whose name is over the limit, beside the others', async () => {
    const tooLong = `${'a'.repeat(MAX_ARTIFACT_NAME_LENGTH)}.png`
    const refs: ArtifactRef[] = ['shot.png', tooLong, tooLong].map((name, index) => ({
      name,
      contentType: 'image/png',
      path: `r/${index}.png`,
    }))
    const answer = makeFetch([])
    const asLimited = (async (url: string, init: RequestInit) => {
      const isPresign = url.endsWith('/v1/artifacts/presign')
      if (
        isPresign &&
        !artifactPresignRequestSchema.safeParse(JSON.parse(String(init.body))).success
      )
        return new Response(null, { status: 400 })
      return answer(url, init)
    }) as typeof fetch

    const result = await uploadArtifacts({
      endpoint: 'http://api.local',
      token: 'fmk_x',
      idempotencyKey: 'k12345678',
      rootDir: '/repo',
      executions: [{ artifacts: refs }],
      deps: { fetchImpl: asLimited, readFile },
    })

    expect(result).toEqual({ uploaded: 3, skipped: 0 })
    expect(new Set(refs.map((ref) => ref.key)).size).toBe(3)
    expect(refs.map((ref) => ref.name)).toEqual(['shot.png', tooLong, tooLong])
  })

  const shots = (count: number): ArtifactRef[] =>
    Array.from({ length: count }, (_, index) => ({
      name: `${index}.png`,
      contentType: 'image/png',
      path: `r/${index}.png`,
    }))

  const refusingStorage = (answers: (() => Response | Promise<Response>)[]): typeof fetch => {
    const presign = makeFetch([])
    let puts = 0
    return (async (url: string, init: RequestInit) => {
      if (url.endsWith('/v1/artifacts/presign')) return presign(url, init)
      const answer = answers[Math.min(puts, answers.length - 1)]!
      puts += 1
      return answer()
    }) as typeof fetch
  }

  const denied = () =>
    new Response(
      '<?xml version="1.0"?><Error><Code>SignatureDoesNotMatch</Code><Message>Check your key.</Message></Error>',
      { status: 403 },
    )
  const kept = () => new Response(null, { status: 200 })

  const sendTo = (fetchImpl: typeof fetch, refs: ArtifactRef[]) =>
    uploadArtifacts({
      endpoint: 'http://api.local',
      token: 'fmk_x',
      idempotencyKey: 'k12345678',
      rootDir: '/repo',
      executions: [{ artifacts: refs }],
      timeoutMs: 50,
      deps: {
        fetchImpl,
        readFile: (path) => {
          if (path.endsWith('gone.png')) throw new Error('ENOENT')
          return readFile()
        },
      },
    })

  it('counts what the storage refused apart from what it could not read, and says why', async () => {
    const refs = [...shots(3), { name: 'gone', contentType: 'image/png', path: 'gone.png' }]
    const gone = () => new Response(null, { status: 507 })

    const result = await sendTo(refusingStorage([denied, kept, gone]), refs)

    expect(result).toEqual({
      uploaded: 1,
      skipped: 1,
      refused: { count: 2, reason: 'status 403: SignatureDoesNotMatch: Check your key.' },
    })
    expect(describeRefused(result.refused!)).toBe(
      '2 artifact(s) refused by the storage with status 403: SignatureDoesNotMatch: Check your key.',
    )
    expect(refs.map((ref) => ref.key !== undefined)).toEqual([false, true, false, false])
  })

  it('remembers what the storage refused before the time ran out', async () => {
    const silent = () => new Promise<Response>(() => undefined)
    const storage = refusingStorage([denied, silent])
    const untilAborted = ({ signal }: RequestInit) =>
      new Promise<never>((_, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason as Error))
      })
    const fetchImpl = ((url: string, init: RequestInit) =>
      Promise.race([storage(url, init), untilAborted(init)])) as typeof fetch

    const result = await sendTo(fetchImpl, shots(3))

    expect(result).toMatchObject({ uploaded: 0, skipped: 2, refused: { count: 1 } })
    expect(result.outOfTime).toMatch(/no answer from/)
  })

  it('throws when presign is rejected', async () => {
    const fetchImpl = (async () => ({ ok: false, status: 503 })) as unknown as typeof fetch
    await expect(
      uploadArtifacts({
        endpoint: 'http://api.local',
        token: 'fmk_x',
        idempotencyKey: 'k12345678',
        rootDir: '/repo',
        executions: [{ artifacts: [{ name: 'a.png', contentType: 'image/png', path: 'r/a.png' }] }],
        deps: { fetchImpl, readFile },
      }),
    ).rejects.toThrow(/503/)
  })
})

describe('attachments of one execution', () => {
  const uploadTo = async (
    stored: Map<string, string>,
    executions: { artifacts: ArtifactRef[] }[],
  ) => {
    const asked: string[][] = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      if (!url.endsWith('/v1/artifacts/presign')) {
        stored.set(url, new TextDecoder().decode(init.body as Uint8Array))
        return { ok: true, status: 200 } as Response
      }
      const { artifacts } = JSON.parse(init.body as string) as ArtifactPresignRequest
      asked.push(artifacts.map(({ name }) => name))
      const items = artifacts.map(({ executionIndex, name }) => {
        const key = `https://store.local/${executionIndex}/${sanitizeObjectKeySegment(name)}`
        return { executionIndex, name, key, uploadUrl: key }
      })
      return { ok: true, status: 200, json: async () => ({ items }) } as Response
    }) as unknown as typeof fetch

    const result = await uploadArtifacts({
      endpoint: 'http://api.local',
      token: 'fmk_x',
      idempotencyKey: 'k12345678',
      rootDir: '/',
      executions,
      deps: { fetchImpl, readFile: (path) => new TextEncoder().encode(`bytes of ${path}`) },
    })
    return { ...result, asked }
  }

  const named = (...names: string[]): ArtifactRef[] =>
    names.map((name, index) => ({ name, contentType: 'image/png', path: `/${index}.png` }))

  const bytesOf = (stored: Map<string, string>, refs: ArtifactRef[]) =>
    refs.map((ref) => stored.get(ref.key ?? ''))

  const ownBytes = (refs: ArtifactRef[]) => refs.map((ref) => `bytes of ${ref.path}`)

  it('keeps the bytes of each one when two have the same name', async () => {
    const stored = new Map<string, string>()
    const refs = named('shot.png', 'shot.png')

    const { uploaded, skipped, asked } = await uploadTo(stored, [{ artifacts: refs }])

    expect({ uploaded, skipped }).toEqual({ uploaded: 2, skipped: 0 })
    expect(bytesOf(stored, refs)).toEqual(ownBytes(refs))
    expect(asked).toEqual([['shot.png', 'shot-2.png']])
    expect(refs.map((ref) => ref.name)).toEqual(['shot.png', 'shot.png'])
  })

  it('keeps the bytes of each one when two names become one object', async () => {
    const stored = new Map<string, string>()
    const refs = named('log file', 'log-file')

    await uploadTo(stored, [{ artifacts: refs }])

    expect(bytesOf(stored, refs)).toEqual(ownBytes(refs))
    expect(refs.map((ref) => ref.name)).toEqual(['log file', 'log-file'])
  })

  it('keeps the bytes of each one when the same names meet across two requests', async () => {
    const stored = new Map<string, string>()
    const others = Array.from({ length: MAX_ARTIFACTS_PER_PRESIGN - 1 }, (_, index) => `n${index}`)
    const refs = named(...others, 'shot', 'shot')

    const { asked } = await uploadTo(stored, [{ artifacts: refs }])

    expect(asked.map((names) => names.length)).toEqual([MAX_ARTIFACTS_PER_PRESIGN, 1])
    expect(bytesOf(stored, refs)).toEqual(ownBytes(refs))
  })

  it('leaves what was sent before as it is when the rest goes later', async () => {
    const stored = new Map<string, string>()
    const refs = named('shot', 'shot')
    refs[0]!.key = 'https://store.local/0/shot'
    stored.set(refs[0]!.key, 'bytes of /0.png')

    await uploadTo(stored, [{ artifacts: refs }])

    expect(bytesOf(stored, refs)).toEqual(ownBytes(refs))
  })
})
