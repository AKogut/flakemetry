import { Writable } from 'node:stream'

import type { PrismaClient } from '@flakemetry/db'
import { describe, expect, it } from 'vitest'

import { buildApp } from '../app'

const DETAIL = 'cannot reach the database at db.example.test:5432'

const brokenApp = () => {
  const log: string[] = []
  const prisma = {
    ingestToken: { findFirst: () => Promise.reject(new Error(DETAIL)) },
  } as unknown as PrismaClient
  const app = buildApp({
    prisma,
    logger: {
      level: 'error',
      stream: new Writable({
        write(line: Buffer, _encoding, done) {
          log.push(line.toString())
          done()
        },
      }),
    },
  })
  return { app, log }
}

const authorization = 'Bearer fmk_x'

describe('an error the server did not expect', () => {
  it.each(['/v1/runs', '/v1/token', '/trpc/runs.list?input=%7B%7D'])(
    'is in the log and not in the answer of %s',
    async (url) => {
      const { app, log } = brokenApp()

      const answer = await app.inject({ url, headers: { authorization } })

      expect(answer.statusCode).toBe(500)
      expect(answer.body).toContain('Its log has the reason')
      expect(answer.body).not.toContain('database')
      expect(answer.body).not.toContain('stack')
      expect(log.join('')).toContain(DETAIL)
      await app.close()
    },
  )

  it('names the request, so the line in the log can be found', async () => {
    const { app, log } = brokenApp()

    const answer = await app.inject({ url: '/v1/runs', headers: { authorization } })

    const { reqId } = JSON.parse(log[0] ?? '{}') as { reqId: string }
    expect(reqId).toBeTruthy()
    expect(answer.json()).toEqual({
      error: 'internal_error',
      message: `the server could not answer this request. Its log has the reason under ${reqId}`,
    })
    await app.close()
  })

  it('leaves the answer to a wrong request as it was', async () => {
    const { app, log } = brokenApp()

    const answer = await app.inject({
      method: 'POST',
      url: '/v1/ingest',
      headers: { authorization, 'content-type': 'application/json' },
      payload: '{"a":',
    })

    expect(answer.statusCode).toBe(400)
    expect(answer.json().message).toContain('not valid JSON')
    expect(log).toEqual([])
    await app.close()
  })
})
