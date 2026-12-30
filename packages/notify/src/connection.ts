import https from 'node:https'
import type { LookupFunction } from 'node:net'
import { Readable } from 'node:stream'

export interface Address {
  address: string
  family: number
}

export interface PostInit {
  method: 'POST'
  redirect: 'manual'
  headers: Record<string, string>
  body: string
  signal: AbortSignal
}

export type Post = (url: string, init: PostInit) => Promise<Response>

const STATUSES_WITHOUT_A_BODY = [204, 205, 304]

const always =
  (addresses: readonly Address[]): LookupFunction =>
  (_hostname, options, done) => {
    if (options.all) done(null, [...addresses])
    else done(null, addresses[0]!.address, addresses[0]!.family)
  }

export const postTo =
  (addresses: readonly Address[]): Post =>
  (url, { method, headers, body, signal }) =>
    new Promise((resolve, reject) => {
      const request = https.request(
        url,
        { method, headers, signal, lookup: always(addresses), agent: false },
        (answer) => {
          const status = answer.statusCode ?? 0
          try {
            const hasBody = !STATUSES_WITHOUT_A_BODY.includes(status)
            if (!hasBody) answer.resume()
            const content = hasBody ? (Readable.toWeb(answer) as ReadableStream) : null
            resolve(new Response(content, { status }))
          } catch (error) {
            answer.destroy()
            reject(error)
          }
        },
      )
      request.on('error', reject)
      request.end(body)
    })
