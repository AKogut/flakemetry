import {
  type _Error as S3Error,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

import {
  DEFAULT_DOWNLOAD_TTL_SECONDS,
  DEFAULT_UPLOAD_TTL_SECONDS,
  type ObjectStore,
  type StoredObject,
} from './store'

export interface S3ObjectStoreOptions {
  bucket: string
  region?: string
  endpoint?: string
  publicEndpoint?: string
  accessKeyId?: string
  secretAccessKey?: string
  forcePathStyle?: boolean
  requestTimeoutMs?: number
}

const CONNECTION_TIMEOUT_MS = 5_000
const REQUEST_TIMEOUT_MS = 60_000

const refusedDeletion = (errors: readonly S3Error[]): Error => {
  const [first] = errors
  return new Error(
    `the object store refused to delete ${errors.length} object(s): ${[first?.Code, first?.Message].filter(Boolean).join(', ')}`,
  )
}

export const createS3ObjectStore = (options: S3ObjectStoreOptions): ObjectStore => {
  const clientFor = (endpoint: string | undefined): S3Client =>
    new S3Client({
      region: options.region ?? 'us-east-1',
      ...(endpoint ? { endpoint } : {}),
      forcePathStyle: options.forcePathStyle ?? Boolean(endpoint),
      requestChecksumCalculation: 'WHEN_REQUIRED',
      requestHandler: {
        connectionTimeout: CONNECTION_TIMEOUT_MS,
        socketTimeout: options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
        requestTimeout: options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
        throwOnRequestTimeout: true,
      },
      ...(options.accessKeyId && options.secretAccessKey
        ? {
            credentials: {
              accessKeyId: options.accessKeyId,
              secretAccessKey: options.secretAccessKey,
            },
          }
        : {}),
    })
  const client = clientFor(options.endpoint)
  const signer = options.publicEndpoint ? clientFor(options.publicEndpoint) : client
  const bucket = options.bucket

  return {
    name: 's3',

    presignUpload(key, contentType, options = {}) {
      return getSignedUrl(
        signer,
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          ContentType: contentType,
          ...(options.contentLength !== undefined ? { ContentLength: options.contentLength } : {}),
        }),
        { expiresIn: options.ttlSeconds ?? DEFAULT_UPLOAD_TTL_SECONDS },
      )
    },

    presignDownload(key, ttlSeconds = DEFAULT_DOWNLOAD_TTL_SECONDS) {
      return getSignedUrl(signer, new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: ttlSeconds,
      })
    },

    async put(key, body, contentType) {
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }),
      )
    },

    async remove(keys) {
      if (keys.length === 0) return
      const { Errors: errors = [] } = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
        }),
      )
      if (errors.length > 0) throw refusedDeletion(errors)
    },

    async list(prefix) {
      const objects: StoredObject[] = []
      let continuationToken: string | undefined
      do {
        const page = await client.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken,
          }),
        )
        for (const item of page.Contents ?? []) {
          if (!item.Key) continue
          objects.push({
            key: item.Key,
            size: item.Size ?? 0,
            lastModified: item.LastModified ?? new Date(0),
          })
        }
        continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
      } while (continuationToken)
      return objects
    },
  }
}
