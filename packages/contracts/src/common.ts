import { z } from 'zod'

export const CONTRACT_VERSION = '0.1.0'

export const idSchema = z.string().uuid()
export const timestampSchema = z.coerce.date()

const FIRST_STORED_DATE = Date.parse('0001-01-01T00:00:00.000Z')
export const LAST_STORED_DATE = Date.parse('9999-12-31T23:59:59.999Z')

export const isStorableDate = (date: Date): boolean =>
  date.getTime() >= FIRST_STORED_DATE && date.getTime() <= LAST_STORED_DATE

export const storableDateSchema = timestampSchema.refine(
  isStorableDate,
  'a date has to be between the years 1 and 9999',
)

export const commitShaSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{7,40}$/)
  .toLowerCase()
export const UNKNOWN_COMMIT = '0000000'
export const isKnownCommit = (commitSha: string): boolean => !/^0+$/.test(commitSha)
export const storableTextSchema = z
  .string()
  .refine((text) => !text.includes('\0'), 'cannot hold a NUL character')
export const semverSchema = z.string().regex(/^\d+\.\d+\.\d+$/)
export const fingerprintSchema = z.string().min(1)

export const testStatusSchema = z.enum(['pass', 'fail', 'skip', 'flaky'])
export const runStatusSchema = z.enum(['running', 'passed', 'failed', 'canceled'])
export const ciProviderSchema = z.enum([
  'github_actions',
  'gitlab_ci',
  'circleci',
  'jenkins',
  'local',
  'other',
])
export const runTriggerSchema = z.enum(['push', 'pull_request', 'schedule', 'manual', 'other'])

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export const JSON_VALUE_ID = 'JsonValue'

export const jsonValueSchema: z.ZodType<JsonValue> = z
  .lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(jsonValueSchema),
      z.record(z.string(), jsonValueSchema),
    ]),
  )
  .meta({ id: JSON_VALUE_ID })

export const MAX_NESTING = 200

export const NESTED_TOO_DEEP = `a value can hold at most ${MAX_NESTING} levels of objects and arrays`

const isHolder = (value: unknown): value is object => typeof value === 'object' && value !== null

export const isNestedTooDeep = (value: unknown): boolean => {
  let holders = [value].filter(isHolder)
  for (let depth = 0; depth < MAX_NESTING && holders.length > 0; depth += 1) {
    holders = holders.flatMap((holder) => Object.values(holder).filter(isHolder))
  }
  return holders.length > 0
}

export const jsonRecordSchema = z.preprocess(
  (value, context) => {
    if (isNestedTooDeep(value)) context.addIssue({ code: 'custom', message: NESTED_TOO_DEEP })
    return value
  },
  z.record(z.string(), jsonValueSchema),
)

export type TestStatus = z.infer<typeof testStatusSchema>
export type RunStatus = z.infer<typeof runStatusSchema>
export type CiProvider = z.infer<typeof ciProviderSchema>
export type RunTrigger = z.infer<typeof runTriggerSchema>
export type JsonRecord = z.infer<typeof jsonRecordSchema>

/**
 * What a project token is allowed to do. `ingest` writes results; `read` serves the public
 * REST API; `quarantine` may change whether a test blocks the build. They are separate so a
 * credential handed to a script or a dashboard cannot also forge test data — and so the
 * one scope that can silence a failing test has to be granted on purpose rather than
 * arriving with the ability to read.
 */
export const TOKEN_SCOPES = ['ingest', 'read', 'quarantine'] as const

export type TokenScope = (typeof TOKEN_SCOPES)[number]

export const isTokenScope = (value: string): value is TokenScope =>
  (TOKEN_SCOPES as readonly string[]).includes(value)
