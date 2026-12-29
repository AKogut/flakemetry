import type { IncomingMessage } from 'node:http'

import proxyAddr from '@fastify/proxy-addr'
import { OTLP_GRPC } from '@flakemetry/contracts'
import {
  Metadata,
  type MetadataValue,
  type sendUnaryData,
  Server,
  ServerCredentials,
  ServerInterceptingCall,
  type ServerInterceptor,
  type ServerUnaryCall,
  type ServiceDefinition,
  status,
} from '@grpc/grpc-js'
import type { FastifyInstance } from 'fastify'

import { RECEIVE_TIMEOUT_MS } from './app'
import { bearerToken } from './auth'
import type { AddressRefusal, TracesOutcome } from './otlp-ingest'
import {
  decodeOtlpProtobuf,
  encodeRetryInfo,
  encodeStatus,
  encodeStatusWithRetry,
  encodeTraceResponse,
} from './otlp-protobuf'
import { retryAfterSeconds } from './rate-limit'
import { apiMetrics } from './telemetry'
import type { TrustProxy } from './trust-proxy'

export const STATUS_DETAILS_KEY = 'grpc-status-details-bin'
export const RETRY_INFO_KEY = 'google.rpc.retryinfo-bin'

export interface GrpcFailure {
  code: status
  details: string
  retryAfterMs?: number
}

export type ExportAnswer = { ok: true; response: Uint8Array } | ({ ok: false } & GrpcFailure)

export const answerExport = (outcome: TracesOutcome): ExportAnswer => {
  switch (outcome.kind) {
    case 'accepted':
      return { ok: true, response: encodeTraceResponse(outcome.partialSuccess) }
    case 'unauthenticated':
      return { ok: false, code: status.UNAUTHENTICATED, details: 'missing or invalid token' }
    case 'forbidden':
      return {
        ok: false,
        code: status.PERMISSION_DENIED,
        details: 'this endpoint needs the "ingest" scope',
      }
    case 'invalid':
      return { ok: false, code: status.INVALID_ARGUMENT, details: outcome.problem }
    case 'refused':
      return {
        ok: false,
        code: outcome.status === 503 ? status.UNAVAILABLE : status.RESOURCE_EXHAUSTED,
        details: outcome.reason,
        retryAfterMs: outcome.retryAfterMs,
      }
  }
}

export const malformedExport = (error: unknown): GrpcFailure => ({
  code: status.INVALID_ARGUMENT,
  details: `malformed OTLP protobuf payload: ${error instanceof Error ? error.message : String(error)}`,
})

export const refusedAddress = (refusal: AddressRefusal): GrpcFailure => ({
  code: status.RESOURCE_EXHAUSTED,
  details: refusal.message,
  retryAfterMs: refusal.retryAfterMs,
})

export const failureStatus = (
  failure: GrpcFailure,
): { code: status; details: string; metadata: Metadata } => {
  const metadata = new Metadata()
  if (failure.retryAfterMs === undefined) {
    metadata.set(STATUS_DETAILS_KEY, Buffer.from(encodeStatus(failure.code, failure.details)))
    return { code: failure.code, details: failure.details, metadata }
  }
  const seconds = retryAfterSeconds(failure.retryAfterMs)
  metadata.set(
    STATUS_DETAILS_KEY,
    Buffer.from(encodeStatusWithRetry(failure.code, failure.details, seconds)),
  )
  metadata.set(RETRY_INFO_KEY, Buffer.from(encodeRetryInfo(seconds)))
  return { code: failure.code, details: failure.details, metadata }
}

const HTTP_ROUTE = '/v1/traces'

const HTTP_EQUIVALENT: Partial<Record<status, number>> = {
  [status.OK]: 200,
  [status.INVALID_ARGUMENT]: 400,
  [status.UNAUTHENTICATED]: 401,
  [status.DEADLINE_EXCEEDED]: 408,
  [status.PERMISSION_DENIED]: 403,
  [status.UNIMPLEMENTED]: 415,
  [status.RESOURCE_EXHAUSTED]: 429,
  [status.UNAVAILABLE]: 503,
}

export const httpEquivalent = (code: status): number => HTTP_EQUIVALENT[code] ?? 500

const texts = (values: MetadataValue[]): string[] =>
  values.filter((value): value is string => typeof value === 'string')

export const tokenFrom = (metadata: Metadata): string | null =>
  bearerToken(texts(metadata.get('authorization'))[0])

export const forwardedFor = (metadata: Metadata): string | undefined => {
  const values = texts(metadata.get('x-forwarded-for'))
  return values.length === 0 ? undefined : values.join(', ')
}

export const clientAddressResolver = (
  trustProxy: TrustProxy,
): ((peer: string, forwarded: string | undefined) => string) => {
  if (trustProxy === false) return (peer) => peer
  const trust = trustProxy === true ? () => true : proxyAddr.compile(trustProxy)
  return (peer, forwarded) => {
    const request = {
      socket: { remoteAddress: peer },
      headers: { 'x-forwarded-for': forwarded },
    } as unknown as IncomingMessage
    const addresses = proxyAddr.all(request, trust)
    return addresses[addresses.length - 1] ?? peer
  }
}

export const parseGrpcPort = (value: string | undefined): number | undefined => {
  const raw = value?.trim() ?? ''
  if (raw === '') return undefined
  const port = Number(raw)
  if (!/^\d+$/.test(raw) || port < 1 || port > 65_535) {
    throw new Error(
      `FLAKEMETRY_OTLP_GRPC_PORT is "${raw}", which is not a port. Set it to a number from 1 to 65535, ${OTLP_GRPC.conventionalPort} by convention, or leave it unset to take OTLP over HTTP only.`,
    )
  }
  return port
}

const traceService: ServiceDefinition = {
  Export: {
    path: OTLP_GRPC.traceExportMethod,
    requestStream: false,
    responseStream: false,
    requestSerialize: (value: Buffer) => value,
    requestDeserialize: (bytes: Buffer) => bytes,
    responseSerialize: (value: Uint8Array) => Buffer.from(value),
    responseDeserialize: (bytes: Buffer) => bytes,
  },
}

const INTERNAL: GrpcFailure = { code: status.INTERNAL, details: 'internal error' }

const TOO_SLOW: GrpcFailure = {
  code: status.DEADLINE_EXCEEDED,
  details: 'the message did not arrive in time',
}

const CONNECTION_AGE_MS = 300_000

export interface OtlpGrpcOptions {
  receiveTimeoutMs?: number
  connectionAgeMs?: number
}

export interface OtlpGrpcServer {
  listen: (host: string, port: number) => Promise<number>
  close: (graceMs?: number) => Promise<void>
}

export const createOtlpGrpcServer = (
  app: FastifyInstance,
  {
    receiveTimeoutMs = RECEIVE_TIMEOUT_MS,
    connectionAgeMs = CONNECTION_AGE_MS,
  }: OtlpGrpcOptions = {},
): OtlpGrpcServer => {
  const ingest = app.otlpIngest
  const clientAddress = clientAddressResolver(ingest.trustProxy)

  const requestDuration: ServerInterceptor = (_method, call) => {
    const startedAt = performance.now()
    return new ServerInterceptingCall(call, {
      sendStatus: (outgoing, proceed) => {
        apiMetrics.requestDuration.record(performance.now() - startedAt, {
          route: HTTP_ROUTE,
          status: httpEquivalent(outgoing.code ?? status.UNKNOWN),
          transport: 'grpc',
        })
        proceed(outgoing)
      },
    })
  }

  const receiveDeadline: ServerInterceptor = (_method, call) => {
    const deadline = setTimeout(() => call.sendStatus(failureStatus(TOO_SLOW)), receiveTimeoutMs)
    const settle = (): void => clearTimeout(deadline)
    return new ServerInterceptingCall(call, {
      start: (next) =>
        next({
          onReceiveMessage: (message, proceed) => {
            settle()
            proceed(message)
          },
          onCancel: settle,
        }),
      sendStatus: (outgoing, proceed) => {
        settle()
        proceed(outgoing)
      },
    })
  }

  const addressGate: ServerInterceptor = (_method, call) => {
    let address = call.getConnectionInfo().remoteAddress ?? ''
    return new ServerInterceptingCall(call, {
      start: (next) =>
        next({
          onReceiveMetadata: (metadata, proceed) => {
            address = clientAddress(address, forwardedFor(metadata))
            ingest.refuseAddress(address).then(
              (refusal) => {
                if (refusal) call.sendStatus(failureStatus(refusedAddress(refusal)))
                else proceed(metadata)
              },
              (error: unknown) => {
                app.log.error({ err: error }, 'OTLP/gRPC address check failed')
                call.sendStatus(failureStatus(INTERNAL))
              },
            )
          },
        }),
      sendStatus: (outgoing, proceed) => {
        if (outgoing.code !== status.UNAUTHENTICATED) {
          proceed(outgoing)
          return
        }
        ingest.countFailedAuth(address).then(
          () => proceed(outgoing),
          () => proceed(outgoing),
        )
      },
    })
  }

  const answer = async (call: ServerUnaryCall<Buffer, Uint8Array>): Promise<ExportAnswer> => {
    let request
    try {
      request = decodeOtlpProtobuf(call.request)
    } catch (error) {
      return { ok: false, ...malformedExport(error) }
    }
    return answerExport(await ingest.acceptTraces(tokenFrom(call.metadata), request))
  }

  const exportTraces = (
    call: ServerUnaryCall<Buffer, Uint8Array>,
    callback: sendUnaryData<Uint8Array>,
  ): void => {
    answer(call).then(
      (result) => {
        if (result.ok) callback(null, result.response)
        else callback(failureStatus(result))
      },
      (error: unknown) => {
        app.log.error({ err: error }, 'OTLP/gRPC export failed')
        callback(failureStatus(INTERNAL))
      },
    )
  }

  const server = new Server({
    'grpc.max_receive_message_length': ingest.maxMessageBytes,
    'grpc.max_connection_age_ms': connectionAgeMs,
    'grpc.max_connection_age_grace_ms': receiveTimeoutMs,
    interceptors: [requestDuration, receiveDeadline, addressGate],
  })
  server.addService(traceService, { Export: exportTraces })

  return {
    listen: async (host, port) => {
      await app.ready()
      const target = `${host.includes(':') ? `[${host}]` : host}:${port}`
      return new Promise<number>((resolve, reject) => {
        server.bindAsync(target, ServerCredentials.createInsecure(), (error, bound) => {
          if (error) reject(error)
          else resolve(bound)
        })
      })
    },
    close: (graceMs = 10_000) =>
      new Promise<void>((resolve) => {
        const force = setTimeout(() => {
          server.forceShutdown()
          resolve()
        }, graceMs)
        server.tryShutdown(() => {
          clearTimeout(force)
          resolve()
        })
      }),
  }
}
