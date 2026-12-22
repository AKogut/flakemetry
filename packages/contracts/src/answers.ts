import { z } from 'zod'

import {
  commitShaSchema,
  idSchema,
  jsonRecordSchema,
  runStatusSchema,
  TOKEN_SCOPES,
} from './common'

export const apiIssueSchema = z
  .object({
    path: z.string().describe('The field, such as `executions.0.durationMs`'),
    message: z.string(),
  })
  .meta({ id: 'ApiIssue' })

export const apiErrorSchema = z.object({
  error: z.string().describe('What went wrong in short, such as `invalid_payload`'),
  message: z.string().optional().describe('The same in words'),
  issues: z.array(apiIssueSchema).optional().describe('The fields that cannot be stored'),
  available: z.array(z.string()).optional().describe('The names of the plugins that are loaded'),
  contentType: z.string().optional().describe('The type of the artifact that was refused'),
  code: z
    .string()
    .optional()
    .describe('Set when the body could not be read at all, such as `FST_ERR_CTP_BODY_TOO_LARGE`'),
  statusCode: z.number().int().optional().describe('Comes with `code`'),
})

export const shardGapSchema = z
  .object({
    variant: z.string().nullable(),
    total: z.number().int().positive().describe('How many shards the run has'),
    missing: z.array(z.number().int().positive()).describe('The first 20 that have not arrived'),
    missingCount: z.number().int().positive(),
  })
  .meta({ id: 'ShardGap' })

export const commitProgressSchema = z
  .object({
    complete: z
      .boolean()
      .describe('`true` when every part of the run has arrived and is processed'),
    waiting: z.boolean().describe('`true` when more can still arrive, so ask again'),
    queuedBatches: z.number().int().nonnegative().describe('Batches that wait to be processed'),
    failedBatches: z.number().int().nonnegative().describe('Batches that could not be processed'),
    missingShards: z.array(shardGapSchema),
    reason: z.string().nullable().describe('What is still to come, in words'),
  })
  .meta({ id: 'CommitProgress' })

export const runSummaryTestSchema = z
  .object({
    testIdentityId: idSchema,
    filePath: z.string(),
    suite: z.string(),
    title: z.string(),
    variant: z.string().nullable(),
    params: jsonRecordSchema.nullable(),
    status: z.enum(['fail', 'flaky']),
    errorMessage: z.string().nullable().describe('The error of its last failed try'),
    firstErrorMessage: z
      .string()
      .nullable()
      .describe('The error of its first failed try that has one'),
    score: z.number().min(0).max(1).nullable().describe('The flaky score, null before the first'),
    quarantined: z.boolean(),
    topReason: z.string().nullable().describe('What the score comes from most, in words'),
    knownIssueRef: z.string().nullable().describe('The issue its error is linked to'),
  })
  .meta({ id: 'RunSummaryTest' })

export const runSummarySchema = z
  .object({
    commitSha: commitShaSchema,
    branch: z.string(),
    prNumber: z.number().int().nullable(),
    runStatus: runStatusSchema,
    failed: z.number().int().nonnegative(),
    flaky: z.number().int().nonnegative(),
    tests: z.array(runSummaryTestSchema).describe('The tests that failed or needed a retry'),
    progress: commitProgressSchema,
  })
  .meta({ id: 'RunSummary' })

export const gateStrictnessSchema = z.enum(['off', 'new', 'any'])

export const gateTestSchema = runSummaryTestSchema
  .extend({
    classification: z
      .enum(['new_failure', 'known_flake'])
      .describe(
        'A known flake is quarantined, scores 0.5 or more, or failed or was flaky on the base branch in the last 14 days',
      ),
    baseFailRate: z
      .number()
      .min(0)
      .max(1)
      .describe('The share of its executions on the base branch that failed or were flaky'),
    baseSampleSize: z.number().int().nonnegative().describe('How many executions that is'),
  })
  .meta({ id: 'GateTest' })

export const prGateSchema = z
  .object({
    commitSha: commitShaSchema,
    branch: z.string(),
    baseBranch: z.string(),
    prNumber: z.number().int().nullable(),
    runStatus: runStatusSchema,
    newFailures: z.number().int().nonnegative(),
    knownFlakes: z.number().int().nonnegative(),
    strictness: gateStrictnessSchema,
    verdict: z.enum(['pass', 'block']),
    tests: z.array(gateTestSchema),
    progress: commitProgressSchema,
  })
  .meta({ id: 'PrGate' })

const nothingProcessedSchema = z.object({
  found: z.literal(false),
  progress: commitProgressSchema,
})

const markdownSchema = z.string().describe('The same as Markdown for a pull request comment')

export const runSummaryAnswerSchema = z.discriminatedUnion('found', [
  z.object({ found: z.literal(true), summary: runSummarySchema, markdown: markdownSchema }),
  nothingProcessedSchema,
])

export const runGateAnswerSchema = z.discriminatedUnion('found', [
  z.object({ found: z.literal(true), gate: prGateSchema, markdown: markdownSchema }),
  nothingProcessedSchema,
])

export const livenessSchema = z.object({ status: z.literal('ok'), service: z.literal('api') })

export const codeownersAnswerSchema = z.object({ ok: z.literal(true) })

export const notificationRoutingAnswerSchema = z.object({
  ok: z.literal(true),
  channels: z.number().int().nonnegative().describe('How many channels the file declares'),
})

export const quarantineAnswerSchema = z.object({
  quarantined: z.boolean(),
  override: z
    .enum(['quarantined', 'released'])
    .nullable()
    .describe('What a person decided, or null when the scorer is in charge'),
  changed: z.boolean().describe('`false` when the test was in this state already'),
})

export const tokenAnswerSchema = z.object({ scopes: z.array(z.enum(TOKEN_SCOPES)) })

const otlpPartialSuccessSchema = z
  .object({
    rejectedSpans: z.string().describe('A number as a string, the way OTLP writes an int64'),
    errorMessage: z.string(),
  })
  .meta({ id: 'OtlpPartialSuccess' })

export const otlpTraceAnswerSchema = z.object({
  partialSuccess: otlpPartialSuccessSchema
    .optional()
    .describe('Set when some spans could not be kept'),
})

export const otlpTraceErrorSchema = z.union([
  apiErrorSchema,
  z.object({ partialSuccess: otlpPartialSuccessSchema }),
])

export type ApiError = z.infer<typeof apiErrorSchema>
export type ShardGap = z.infer<typeof shardGapSchema>
export type CommitProgress = z.infer<typeof commitProgressSchema>
export type RunSummaryTest = z.infer<typeof runSummaryTestSchema>
export type RunSummary = z.infer<typeof runSummarySchema>
export type GateStrictness = z.infer<typeof gateStrictnessSchema>
export type GateTest = z.infer<typeof gateTestSchema>
export type PrGate = z.infer<typeof prGateSchema>
