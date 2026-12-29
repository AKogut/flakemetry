import { z } from 'zod'

import {
  ciProviderSchema,
  commitShaSchema,
  jsonRecordSchema,
  runStatusSchema,
  runTriggerSchema,
  semverSchema,
  storableTextSchema,
  testStatusSchema,
  timestampSchema,
} from './common'

export const MAX_REQUEST_BYTES = 8 * 1024 * 1024

export const MAX_VARIANT_LENGTH = 100

export const MAX_STORED_INTEGER = 2 ** 31 - 1

export const MAX_DURATION_MS = MAX_STORED_INTEGER

const DURATION_LIMIT = `a duration can be at most ${MAX_DURATION_MS} ms, about 24.8 days`

const storedInteger = z
  .number()
  .int()
  .max(MAX_STORED_INTEGER, `a number can be at most ${MAX_STORED_INTEGER}`)

const FIRST_STORED_DATE = Date.parse('0001-01-01T00:00:00.000Z')
const LAST_STORED_DATE = Date.parse('9999-12-31T23:59:59.999Z')

export const isStorableDate = (date: Date): boolean =>
  date.getTime() >= FIRST_STORED_DATE && date.getTime() <= LAST_STORED_DATE

const storedDate = timestampSchema.refine(
  isStorableDate,
  'a date has to be between the years 1 and 9999',
)

const FIRST_REAL_DATE = Date.parse('2000-01-01T00:00:00.000Z')
const CLOCK_ERROR_MS = 24 * 60 * 60 * 1000

export const isRealDate = (date: Date, latest = Date.now() + CLOCK_ERROR_MS): boolean =>
  date.getTime() >= FIRST_REAL_DATE && date.getTime() <= latest

const NOT_A_REAL_DATE =
  'a date has to be in 2000 or later and at most one day ahead of now. Check the clock of the machine that ran the tests'

const startDate = timestampSchema.refine((date) => isRealDate(date), NOT_A_REAL_DATE)
const endDate = timestampSchema.refine(
  (date) => isRealDate(date, LAST_STORED_DATE),
  NOT_A_REAL_DATE,
)

export const isStorablePeriod = (startedAt: Date, finishedAt: Date): boolean =>
  finishedAt.getTime() - startedAt.getTime() <= MAX_DURATION_MS

export const totalDurationMs = (tests: readonly { durationMs: number }[]): number =>
  Math.min(
    tests.reduce((total, { durationMs }) => total + durationMs, 0),
    MAX_DURATION_MS,
  )

export const ingestResourceSchema = z.object({
  ciProvider: ciProviderSchema,
  ciRunId: z.string().nullish(),
  commitSha: commitShaSchema,
  branch: z.string().min(1),
  prNumber: storedInteger.positive().nullish(),
  trigger: runTriggerSchema,
  shardIndex: storedInteger.min(1).nullish(),
  shardTotal: storedInteger.min(1).nullish(),
  variant: z.string().min(1).max(MAX_VARIANT_LENGTH).nullish(),
})

export const ingestErrorSchema = z.object({
  type: z.string().nullish(),
  message: z.string().min(1),
  stack: z.string().nullish(),
})

export const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024

export const ALLOWED_ARTIFACT_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'video/webm',
  'video/mp4',
  'application/zip',
  'application/json',
  'text/plain',
  'text/html',
] as const

export const artifactContentType = (contentType: string): string =>
  contentType.split(';')[0]!.trim().toLowerCase()

export const isAllowedArtifactContentType = (contentType: string): boolean =>
  (ALLOWED_ARTIFACT_CONTENT_TYPES as readonly string[]).includes(artifactContentType(contentType))

export const artifactRefSchema = z
  .object({
    name: z.string().min(1),
    contentType: z.string().min(1),
    path: z.string().min(1).describe('Where it was on the machine that ran the test'),
    key: z.string().min(1).nullish().describe('Where it is in the object storage'),
    sizeBytes: z.number().int().nonnegative().max(MAX_ARTIFACT_BYTES).nullish(),
  })
  .meta({ id: 'ArtifactRef' })

const MAX_OBJECT_KEY_SEGMENT_LENGTH = 120
const UNNAMED_OBJECT = 'artifact'

const keepSafeCharacters = (value: string): string =>
  value
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|(?<![-.])[-.]+$/g, '')

export const sanitizeObjectKeySegment = (value: string): string =>
  keepSafeCharacters(value).slice(0, MAX_OBJECT_KEY_SEGMENT_LENGTH) || UNNAMED_OBJECT

const numberedArtifactName = (name: string, copy: number): string => {
  const whole = name.trimEnd()
  const extension = /\.[a-zA-Z0-9]{1,16}$/.exec(whole)?.[0] ?? ''
  const ending = `-${copy}${extension}`
  const stem = keepSafeCharacters(whole.slice(0, whole.length - extension.length))
  const room = MAX_OBJECT_KEY_SEGMENT_LENGTH - ending.length
  return sanitizeObjectKeySegment(`${stem.slice(0, room) || UNNAMED_OBJECT}${ending}`)
}

export interface NamedArtifact {
  executionIndex: number
  name: string
}

export const distinctArtifactNames = (artifacts: readonly NamedArtifact[]): string[] => {
  const objectOf = ({ executionIndex, name }: NamedArtifact): string =>
    `${executionIndex}/${sanitizeObjectKeySegment(name)}`
  const taken = new Set(artifacts.map(objectOf))
  const copies = new Map<string, number>()

  return artifacts.map((artifact) => {
    const wanted = objectOf(artifact)
    let copy = copies.get(wanted) ?? 0
    let asked = artifact
    if (copy > 0) {
      do {
        copy += 1
        asked = { ...artifact, name: numberedArtifactName(artifact.name, copy) }
      } while (taken.has(objectOf(asked)))
      taken.add(objectOf(asked))
    }
    copies.set(wanted, Math.max(copy, 1))
    return asked.name
  })
}

export const MAX_SPANS_PER_EXECUTION = 500
export const MAX_SPANS_PER_TRACE = 100_000

export const spanKindSchema = z.enum(['step', 'http', 'browser', 'other'])

export const spanStatusSchema = z.enum(['ok', 'error', 'unset'])

export const ingestSpanSchema = z.object({
  spanId: z.string().min(1),
  parentSpanId: z.string().min(1).nullish(),
  name: z.string().min(1),
  kind: spanKindSchema.default('other'),
  status: spanStatusSchema.default('unset'),
  startedAt: timestampSchema,
  durationMs: z.number().int().nonnegative(),
  attributes: jsonRecordSchema.nullish(),
  error: ingestErrorSchema.nullish(),
})

const acceptedExecutionSchema = z.object({
  filePath: z.string().min(1),
  suite: z.string(),
  title: z.string().min(1),
  params: jsonRecordSchema.nullish(),
  status: testStatusSchema,
  attempt: storedInteger.min(1).default(1),
  retryOfIndex: z.number().int().nonnegative().nullish(),
  startedAt: storedDate,
  durationMs: z.number().int().nonnegative().max(MAX_DURATION_MS, DURATION_LIMIT),
  error: ingestErrorSchema.nullish(),
  artifacts: z.array(artifactRefSchema).nullish(),
  attributes: jsonRecordSchema.nullish(),
  traceId: z.string().min(1).nullish(),
  spanId: z.string().min(1).nullish(),
  spans: z.array(ingestSpanSchema).max(MAX_SPANS_PER_EXECUTION).nullish(),
})

export const ingestExecutionSchema = acceptedExecutionSchema.extend({ startedAt: startDate })

const acceptedRunFields = z.object({
  status: runStatusSchema,
  startedAt: storedDate,
  finishedAt: storedDate.nullish(),
  traceId: z.string().min(1).nullish(),
})

const withStorablePeriod = (run: typeof acceptedRunFields) =>
  run.refine(
    ({ startedAt, finishedAt }) => !finishedAt || isStorablePeriod(startedAt, finishedAt),
    {
      path: ['finishedAt'],
      message: `the run ended too long after its start: ${DURATION_LIMIT}`,
    },
  )

export const ingestRunSchema = withStorablePeriod(
  acceptedRunFields.extend({ startedAt: startDate, finishedAt: endDate.nullish() }),
)

export const MIN_IDEMPOTENCY_KEY_LENGTH = 8
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128
export const MAX_EXECUTIONS_PER_BATCH = 5000

export const acceptedRunBatchSchema = z.object({
  contractVersion: semverSchema,
  idempotencyKey: z.string().min(MIN_IDEMPOTENCY_KEY_LENGTH).max(MAX_IDEMPOTENCY_KEY_LENGTH),
  resource: ingestResourceSchema,
  run: withStorablePeriod(acceptedRunFields),
  executions: z.array(acceptedExecutionSchema).max(MAX_EXECUTIONS_PER_BATCH),
})

export const assembledRunSchema = acceptedRunBatchSchema.extend({
  executions: z.array(acceptedExecutionSchema),
})

export const ingestRunBatchSchema = acceptedRunBatchSchema.extend({
  run: ingestRunSchema,
  executions: z.array(ingestExecutionSchema).max(MAX_EXECUTIONS_PER_BATCH),
})

export const recordedRunSchema = ingestRunBatchSchema.extend({
  executions: z.array(ingestExecutionSchema),
})

export const junitIngestSchema = z.object({
  idempotencyKey: z.string().min(MIN_IDEMPOTENCY_KEY_LENGTH).max(MAX_IDEMPOTENCY_KEY_LENGTH),
  resource: ingestResourceSchema,
  xml: z.string().min(1),
  variant: z.string().min(1).max(100).nullish(),
})

export const ingestAckSchema = z.object({
  receiptId: z.string().min(1),
  acceptedExecutions: z.number().int().nonnegative(),
  deduplicated: z
    .boolean()
    .optional()
    .describe('`true` when a run with this `idempotencyKey` was sent before'),
})

export const MAX_ARTIFACTS_PER_PRESIGN = 200
export const MAX_ARTIFACT_NAME_LENGTH = 1_024

export const artifactPresignItemSchema = z.object({
  executionIndex: z.number().int().nonnegative(),
  name: z.string().min(1).max(MAX_ARTIFACT_NAME_LENGTH),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative().max(MAX_ARTIFACT_BYTES),
})

export const artifactPresignRequestSchema = z.object({
  idempotencyKey: z.string().min(8).max(128),
  artifacts: z.array(artifactPresignItemSchema).min(1).max(MAX_ARTIFACTS_PER_PRESIGN),
})

export const artifactPresignItemResultSchema = z
  .object({
    executionIndex: z.number().int().nonnegative(),
    name: z.string().min(1),
    key: z.string().min(1),
    uploadUrl: z.string().min(1),
  })
  .meta({ id: 'PresignedArtifact' })

export const artifactPresignResponseSchema = z.object({
  items: z.array(artifactPresignItemResultSchema),
})

export const MAX_CODEOWNERS_BYTES = 200_000

export const codeownersUploadSchema = z.object({
  content: z
    .string()
    .max(MAX_CODEOWNERS_BYTES)
    .refine((content) => !content.includes('\0'), 'CODEOWNERS has to be a text file in UTF-8'),
})

export const quarantineSetSchema = z.object({
  decision: z
    .enum(['quarantined', 'released', 'auto'])
    .describe(
      'quarantined and released are a person deciding; auto returns the test to the scorer',
    ),
  reason: storableTextSchema.max(200).optional().describe('Why, shown beside the test'),
})

export type JunitIngestRequest = z.infer<typeof junitIngestSchema>
export type IngestResource = z.infer<typeof ingestResourceSchema>
export type IngestError = z.infer<typeof ingestErrorSchema>
export type ArtifactRef = z.infer<typeof artifactRefSchema>
export type SpanKind = z.infer<typeof spanKindSchema>
export type SpanStatus = z.infer<typeof spanStatusSchema>
export type IngestSpan = z.infer<typeof ingestSpanSchema>
export type IngestExecution = z.infer<typeof ingestExecutionSchema>
export type IngestRun = z.infer<typeof ingestRunSchema>
export type IngestRunBatch = z.infer<typeof ingestRunBatchSchema>
export type IngestAck = z.infer<typeof ingestAckSchema>
export type ArtifactPresignItem = z.infer<typeof artifactPresignItemSchema>
export type ArtifactPresignRequest = z.infer<typeof artifactPresignRequestSchema>
export type ArtifactPresignItemResult = z.infer<typeof artifactPresignItemResultSchema>
export type ArtifactPresignResponse = z.infer<typeof artifactPresignResponseSchema>
export type CodeownersUpload = z.infer<typeof codeownersUploadSchema>
export type QuarantineSetRequest = z.infer<typeof quarantineSetSchema>
