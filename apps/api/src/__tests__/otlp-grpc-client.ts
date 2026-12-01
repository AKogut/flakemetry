import { connect, type IncomingHttpHeaders } from 'node:http2'

import { OTLP_GRPC } from '@flakemetry/contracts'
import {
  Client,
  compressionAlgorithms,
  credentials,
  Metadata,
  type ServiceError,
  status,
} from '@grpc/grpc-js'
import protobuf from 'protobufjs'

export interface GrpcAnswer {
  code: number
  details: string
  trailers: Metadata | null
  response: Buffer | null
}

export const exportOverGrpc = (
  port: number,
  body: Buffer,
  headers: Record<string, string> = {},
  options: { gzip?: boolean } = {},
): Promise<GrpcAnswer> =>
  new Promise((resolve) => {
    const client = new Client(
      `127.0.0.1:${port}`,
      credentials.createInsecure(),
      options.gzip ? { 'grpc.default_compression_algorithm': compressionAlgorithms.gzip } : {},
    )
    const metadata = new Metadata()
    for (const [key, value] of Object.entries(headers)) metadata.set(key, value)
    client.makeUnaryRequest(
      OTLP_GRPC.traceExportMethod,
      (value: Buffer) => value,
      (bytes: Buffer) => bytes,
      body,
      metadata,
      (error: ServiceError | null, response?: Buffer) => {
        client.close()
        if (error) {
          resolve({
            code: error.code,
            details: error.details,
            trailers: error.metadata,
            response: null,
          })
        } else {
          resolve({ code: status.OK, details: '', trailers: null, response: response ?? null })
        }
      },
    )
  })

export interface RawAnswer {
  code: number
  details: string
  statusDetails: Buffer | null
}

export const rawExport = (
  port: number,
  frame: { message: Buffer; compressed?: boolean; encoding?: string },
  headers: Record<string, string> = {},
): Promise<RawAnswer> =>
  new Promise((resolve, reject) => {
    const session = connect(`http://127.0.0.1:${port}`)
    session.on('error', reject)
    const prefix = Buffer.alloc(5)
    prefix.writeUInt8(frame.compressed ? 1 : 0, 0)
    prefix.writeUInt32BE(frame.message.length, 1)
    const stream = session.request({
      ':method': 'POST',
      ':path': OTLP_GRPC.traceExportMethod,
      'content-type': 'application/grpc',
      te: 'trailers',
      ...(frame.encoding ? { 'grpc-encoding': frame.encoding } : {}),
      ...headers,
    })
    let received: IncomingHttpHeaders = {}
    stream.on('response', (response) => {
      received = { ...received, ...response }
    })
    stream.on('trailers', (trailers) => {
      received = { ...received, ...trailers }
    })
    stream.on('data', () => undefined)
    const finish = () => {
      session.close()
      if (received['grpc-status'] === undefined) {
        reject(new Error('the stream closed without a grpc-status'))
        return
      }
      const details = received['grpc-status-details-bin']
      resolve({
        code: Number(received['grpc-status']),
        details: decodeURIComponent(String(received['grpc-message'] ?? '')),
        statusDetails: typeof details === 'string' ? Buffer.from(details, 'base64') : null,
      })
    }
    stream.on('error', () => undefined)
    stream.on('close', finish)
    stream.end(Buffer.concat([prefix, frame.message]))
  })

const fieldsOf = (bytes: Uint8Array): Map<number, (number | Uint8Array)[]> => {
  const reader = protobuf.Reader.create(bytes)
  const fields = new Map<number, (number | Uint8Array)[]>()
  while (reader.pos < reader.len) {
    const tag = reader.uint32()
    const field = tag >>> 3
    const wireType = tag & 7
    let value: number | Uint8Array
    if (wireType === 0) value = reader.uint32()
    else if (wireType === 2) value = reader.bytes()
    else {
      reader.skipType(wireType)
      continue
    }
    fields.set(field, [...(fields.get(field) ?? []), value])
  }
  return fields
}

const retryDelayOf = (retryInfo: Uint8Array): number | undefined => {
  const delay = fieldsOf(retryInfo).get(1)?.[0]
  return delay instanceof Uint8Array ? Number(fieldsOf(delay).get(1)?.[0] ?? 0) : undefined
}

const text = (value: number | Uint8Array | undefined): string | undefined =>
  value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : undefined

export interface RichStatus {
  code: number
  message: string
  details: { typeUrl: string; retryDelaySeconds?: number }[]
}

export const richStatusOf = (bytes: Uint8Array): RichStatus => {
  const status = fieldsOf(bytes)
  return {
    code: Number(status.get(1)?.[0] ?? 0),
    message: text(status.get(2)?.[0]) ?? '',
    details: (status.get(3) ?? []).map((detail) => {
      const any = fieldsOf(detail as Uint8Array)
      const typeUrl = text(any.get(1)?.[0]) ?? ''
      const value = any.get(2)?.[0]
      if (!(value instanceof Uint8Array)) return { typeUrl }
      const retryDelaySeconds = retryDelayOf(value)
      return retryDelaySeconds === undefined ? { typeUrl } : { typeUrl, retryDelaySeconds }
    }),
  }
}

export const retryInfoFrom = (trailers: Metadata | null): number | undefined => {
  const value = trailers?.get('google.rpc.retryinfo-bin')[0]
  return Buffer.isBuffer(value) ? retryDelayOf(value) : undefined
}

export const richStatusFrom = (trailers: Metadata | null): RichStatus | null => {
  const value = trailers?.get('grpc-status-details-bin')[0]
  return Buffer.isBuffer(value) ? richStatusOf(value) : null
}
