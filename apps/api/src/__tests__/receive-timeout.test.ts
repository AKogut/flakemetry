import { connect } from 'node:http2'

import { OTLP_GRPC } from '@flakemetry/contracts'
import type { PrismaClient } from '@flakemetry/db'
import { Client, credentials, status } from '@grpc/grpc-js'
import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, RECEIVE_TIMEOUT_MS } from '../app'
import { createOtlpGrpcServer, type OtlpGrpcServer } from '../otlp-grpc'
import { rawExport } from './otlp-grpc-client'

const prisma = {} as PrismaClient

const startExport = (port: number) => {
  const session = connect(`http://127.0.0.1:${port}`)
  session.on('error', () => undefined)
  const stream = session.request({
    ':method': 'POST',
    ':path': OTLP_GRPC.traceExportMethod,
    'content-type': 'application/grpc',
    te: 'trailers',
  })
  stream.on('error', () => undefined)
  stream.write(Buffer.from([0, 0, 0, 4, 0, 1, 2, 3]))
  return {
    status: new Promise<number>((resolve) => {
      stream.on('response', (headers) => resolve(Number(headers['grpc-status'])))
    }),
    closed: new Promise<void>((resolve) => session.on('close', resolve)),
    end: () => session.destroy(),
  }
}

const exportWith = (client: Client): Promise<number> =>
  new Promise((resolve) => {
    client.makeUnaryRequest(
      OTLP_GRPC.traceExportMethod,
      (value: Buffer) => value,
      (bytes: Buffer) => bytes,
      Buffer.alloc(0),
      (error) => resolve(error?.code ?? status.OK),
    )
  })

describe('the time a request has to arrive', () => {
  let app: ReturnType<typeof buildApp>
  let grpc: OtlpGrpcServer | undefined

  afterEach(async () => {
    await grpc?.close(0)
    grpc = undefined
    await app.close()
  })

  it('is limited over HTTP', () => {
    app = buildApp({ prisma })
    expect(app.server.requestTimeout).toBe(RECEIVE_TIMEOUT_MS)
  })

  it('is limited over gRPC', async () => {
    app = buildApp({ prisma })
    grpc = createOtlpGrpcServer(app, { receiveTimeoutMs: 200 })
    const port = await grpc.listen('127.0.0.1', 0)

    const unfinished = startExport(port)

    expect(await unfinished.status).toBe(status.DEADLINE_EXCEEDED)
    unfinished.end()
  })

  it('ends a gRPC connection that stays open with an unfinished message', async () => {
    app = buildApp({ prisma })
    grpc = createOtlpGrpcServer(app, { receiveTimeoutMs: 200, connectionAgeMs: 200 })
    const port = await grpc.listen('127.0.0.1', 0)

    await expect(startExport(port).closed).resolves.toBeUndefined()
  })

  it('lets a client go on over a new gRPC connection', async () => {
    app = buildApp({ prisma })
    grpc = createOtlpGrpcServer(app, { receiveTimeoutMs: 1_000, connectionAgeMs: 100 })
    const port = await grpc.listen('127.0.0.1', 0)
    const client = new Client(`127.0.0.1:${port}`, credentials.createInsecure())
    const codes: number[] = []

    for (let sent = 0; sent < 20; sent += 1) {
      codes.push(await exportWith(client))
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    client.close()

    expect(new Set(codes)).toEqual(new Set([status.UNAUTHENTICATED]))
  })

  it('does not end a message that arrived', async () => {
    app = buildApp({ prisma })
    grpc = createOtlpGrpcServer(app, { receiveTimeoutMs: 1_000 })
    const port = await grpc.listen('127.0.0.1', 0)

    const answer = await rawExport(port, { message: Buffer.alloc(0) })

    expect(answer.code).toBe(status.UNAUTHENTICATED)
  })
})
