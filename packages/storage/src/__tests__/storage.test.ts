import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'

import { describe, expect, it } from 'vitest'

import { createMemoryObjectStore } from '../memory'
import { resolveObjectStore } from '../resolve'
import { pruneArtifacts, pruneArtifactsToSize } from '../retention'
import { createS3ObjectStore } from '../s3'
import { artifactKey, type ObjectStore, projectArtifactPrefix } from '../store'

describe('artifact keys', () => {
  it('namespaces by org, project, run, execution index and sanitizes the name', () => {
    const key = artifactKey({
      orgId: 'org-1',
      projectId: 'proj-1',
      idempotencyKey: 'gh-42-1',
      executionIndex: 3,
      name: 'trace file.zip',
    })
    expect(key).toBe('org/org-1/proj/proj-1/run/gh-42-1/3/trace-file.zip')
    expect(key.startsWith(projectArtifactPrefix('org-1', 'proj-1'))).toBe(true)
  })

  const keyOf = (idempotencyKey: string, name = 'shot.png') =>
    artifactKey({ orgId: 'o', projectId: 'p', idempotencyKey, executionIndex: 0, name })

  it('never lets a name escape its prefix', () => {
    expect(keyOf('gh-42-1', '../../etc/passwd')).toBe('org/o/proj/p/run/gh-42-1/0/etc-passwd')
    expect(keyOf('gh-42-1', '   ')).toBe('org/o/proj/p/run/gh-42-1/0/artifact')
  })

  it('gives every run its own place, whatever its key looks like', () => {
    const long = 'k'.repeat(120)
    const keys = ['nightly a', 'nightly-a', 'nightly/a', long, `${long}-shard1`, `${long}-shard2`]
    expect(new Set(keys.map((key) => keyOf(key))).size).toBe(keys.length)
    expect(keyOf('nightly-a')).toBe('org/o/proj/p/run/nightly-a/0/shot.png')
  })
})

describe('memory object store', () => {
  it('stores, lists and presigns objects', async () => {
    const store = createMemoryObjectStore()
    await store.put('org/o/proj/p/run/r/0/shot.png', new Uint8Array([1, 2, 3]), 'image/png')

    const listed = await store.list('org/o/proj/p/')
    expect(listed).toHaveLength(1)
    expect(listed[0]?.size).toBe(3)

    expect(await store.presignUpload('k', 'image/png')).toContain('upload=1')
    expect(await store.presignDownload('k')).toContain('/k?')
  })
})

describe('retention', () => {
  it('deletes only objects older than the cutoff', async () => {
    let clock = new Date('2026-07-01T00:00:00Z')
    const store = createMemoryObjectStore({ now: () => clock })

    await store.put('org/o/proj/p/run/old/0/a.png', new Uint8Array([1]), 'image/png')
    clock = new Date('2026-07-29T00:00:00Z')
    await store.put('org/o/proj/p/run/new/0/b.png', new Uint8Array([1]), 'image/png')

    const result = await pruneArtifacts(store, {
      olderThanDays: 14,
      now: new Date('2026-07-30T00:00:00Z'),
    })

    expect(result.scanned).toBe(2)
    expect(result.deleted).toEqual(['org/o/proj/p/run/old/0/a.png'])
    expect((await store.list('')).map((o) => o.key)).toEqual(['org/o/proj/p/run/new/0/b.png'])
  })
})

describe('resolveObjectStore', () => {
  it('returns null when no bucket is configured', () => {
    expect(resolveObjectStore({})).toBeNull()
  })

  it('builds an s3 store with path-style for a MinIO endpoint', () => {
    let seen: unknown
    const store = resolveObjectStore(
      {
        FLAKEMETRY_S3_BUCKET: 'artifacts',
        FLAKEMETRY_S3_ENDPOINT: 'http://localhost:9000',
        FLAKEMETRY_S3_FORCE_PATH_STYLE: 'true',
      },
      {
        createS3: (options) => {
          seen = options
          return createMemoryObjectStore()
        },
      },
    )
    expect(store).not.toBeNull()
    expect(seen).toMatchObject({ bucket: 'artifacts', forcePathStyle: true })
  })

  const minio = {
    FLAKEMETRY_S3_BUCKET: 'artifacts',
    FLAKEMETRY_S3_ENDPOINT: 'http://minio:9000',
    FLAKEMETRY_S3_ACCESS_KEY_ID: 'key',
    FLAKEMETRY_S3_SECRET_ACCESS_KEY: 'secret',
  }

  it('signs links for the public endpoint when there is one', async () => {
    const store = resolveObjectStore({
      ...minio,
      FLAKEMETRY_S3_PUBLIC_ENDPOINT: 'https://artifacts.example.com',
    })

    expect(await store?.presignUpload('run/shot.png', 'image/png')).toMatch(
      /^https:\/\/artifacts\.example\.com\/artifacts\/run\/shot\.png\?/,
    )
    expect(await store?.presignDownload('run/shot.png')).toMatch(
      /^https:\/\/artifacts\.example\.com\/artifacts\/run\/shot\.png\?/,
    )
  })

  it('signs links for the endpoint itself when no public one is set', async () => {
    const store = resolveObjectStore({ ...minio, FLAKEMETRY_S3_PUBLIC_ENDPOINT: '' })

    expect(await store?.presignUpload('run/shot.png', 'image/png')).toContain('http://minio:9000/')
    expect(await store?.presignDownload('run/shot.png')).toContain('http://minio:9000/')
  })

  it('reads and writes through the endpoint, never through the public one', async () => {
    const seen: string[] = []
    const server = createServer((request, response) => {
      seen.push(`${request.method} ${request.url?.split('?')[0]}`)
      response.setHeader('content-type', 'application/xml')
      response.end('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>')
    })
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
    const { port } = server.address() as AddressInfo
    try {
      const store = resolveObjectStore({
        ...minio,
        FLAKEMETRY_S3_ENDPOINT: `http://127.0.0.1:${port}`,
        FLAKEMETRY_S3_PUBLIC_ENDPOINT: 'http://public.invalid',
      })

      expect(await store?.list('run/')).toEqual([])
      expect(seen).toEqual(['GET /artifacts/'])
    } finally {
      server.close()
    }
  })
})

describe('pruneArtifactsToSize', () => {
  const at = (day: number) => new Date(Date.UTC(2026, 8, day))

  it('removes the oldest objects until the prefix fits the cap, and nothing else', async () => {
    let clock = at(1)
    const store = createMemoryObjectStore({ now: () => clock })
    await store.put('org/o/project/p/a', new Uint8Array(400), 'image/png')
    clock = at(2)
    await store.put('org/o/project/p/b', new Uint8Array(400), 'image/png')
    clock = at(3)
    await store.put('org/o/project/p/c', new Uint8Array(400), 'image/png')
    await store.put('org/o/project/other/d', new Uint8Array(400), 'image/png')

    const result = await pruneArtifactsToSize(store, { prefix: 'org/o/project/p/', maxBytes: 800 })

    expect(result.deleted).toEqual(['org/o/project/p/a'])
    expect(result.bytesAfter).toBe(800)
    expect((await store.list('org/o/project/')).map((object) => object.key).sort()).toEqual([
      'org/o/project/other/d',
      'org/o/project/p/b',
      'org/o/project/p/c',
    ])
  })

  it('leaves a prefix already under the cap alone', async () => {
    const store = createMemoryObjectStore()
    await store.put('org/o/project/p/a', new Uint8Array(100), 'image/png')
    expect(
      (await pruneArtifactsToSize(store, { prefix: 'org/o/', maxBytes: 1000 })).deleted,
    ).toEqual([])
  })
})

describe('the S3 store', () => {
  const LISTING = `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>org/a/x.png</Key>
    <Size>5</Size><LastModified>2020-01-01T00:00:00.000Z</LastModified></Contents></ListBucketResult>`
  const REFUSAL = `<DeleteResult><Error><Key>org/a/x.png</Key><Code>AccessDenied</Code>
    <Message>Access Denied</Message></Error></DeleteResult>`

  const withStore = async (
    answer: RequestListener,
    use: (store: ObjectStore) => Promise<void>,
  ): Promise<void> => {
    const server = createServer(answer)
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
    const { port } = server.address() as AddressInfo
    try {
      await use(
        createS3ObjectStore({
          bucket: 'artifacts',
          endpoint: `http://127.0.0.1:${port}`,
          accessKeyId: 'key',
          secretAccessKey: 'secret',
          requestTimeoutMs: 100,
        }),
      )
    } finally {
      server.closeAllConnections()
      server.close()
    }
  }

  it('signs an upload without the checksum of a body it has not seen', async () => {
    await withStore(
      () => undefined,
      async (store) => {
        const url = new URL(await store.presignUpload('x.png', 'image/png', { contentLength: 5 }))

        expect([...url.searchParams.keys()].filter((key) => /checksum/i.test(key))).toEqual([])
        expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-length')
      },
    )
  })

  it('gives up on a store that takes the request and never answers', async () => {
    await withStore(
      () => undefined,
      async (store) => {
        await expect(store.list('org/')).rejects.toThrow(/100\s?ms|timeout/i)
      },
    )
  })

  it('gives up on a store that stops in the middle of an answer', async () => {
    await withStore(
      (_request, response) => {
        response.setHeader('content-type', 'application/xml')
        response.write(LISTING.slice(0, 40))
      },
      async (store) => {
        await expect(store.list('org/')).rejects.toThrow()
      },
    )
  })

  it('does not count an object as deleted when the store refused', async () => {
    await withStore(
      (request, response) => {
        response.setHeader('content-type', 'application/xml')
        response.end(request.method === 'GET' ? LISTING : REFUSAL)
      },
      async (store) => {
        await expect(pruneArtifacts(store, { olderThanDays: 1 })).rejects.toThrow(
          'the object store refused to delete 1 object(s): AccessDenied, Access Denied',
        )
      },
    )
  })
})
