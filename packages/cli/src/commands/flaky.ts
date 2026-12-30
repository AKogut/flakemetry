import { type JsonRecord, testLabel } from '@flakemetry/contracts'
import { describeAnswer } from '@flakemetry/sdk'

import { printable, printableJson } from '../printable'
import type { CommandModule } from '../registry'
import { askServer, NOT_FROM_FLAKEMETRY, readAnswer } from '../server-request'

export interface FlakyRow {
  testIdentityId: string
  title: string
  variant?: string | null
  params?: JsonRecord | null
  suite: string
  filePath: string
  score: number
  quarantined: boolean
  lastFlakedAt?: string | null
  owner?: string | null
}

export interface FlakyQuery {
  endpoint: string
  token: string
  limit?: number
  minScore?: number
  quarantinedOnly?: boolean
  all?: boolean
  owner?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export type FlakyOutcome =
  { ok: true; rows: FlakyRow[] } | { ok: false; reason: string; hint?: string }

const wantsSignalOnly = (query: FlakyQuery): boolean => !query.quarantinedOnly && !query.all

const readFlaky = async (response: Response, query: FlakyQuery): Promise<FlakyOutcome> => {
  if (response.status === 403) {
    return {
      ok: false,
      reason: 'the token is valid but not allowed to read',
      // The distinction matters: nothing about the token is wrong, it simply was not created
      // for this, and rotating it would not help.
      hint: 'create a token with the "read" scope under Settings → Ingest tokens',
    }
  }
  if (response.status === 401) {
    return { ok: false, reason: 'the token was rejected', hint: 'check FLAKEMETRY_TOKEN' }
  }
  if (!response.ok) {
    return { ok: false, reason: await describeAnswer(response, query.token) }
  }

  const body = (await readAnswer(response)) as { items?: FlakyRow[] } | null
  if (!Array.isArray(body?.items)) return { ok: false, ...NOT_FROM_FLAKEMETRY }
  return {
    ok: true,
    rows: body.items.filter(
      (row) =>
        (!query.quarantinedOnly || row.quarantined) &&
        (!wantsSignalOnly(query) || row.lastFlakedAt !== null),
    ),
  }
}

export const fetchFlaky = async (query: FlakyQuery): Promise<FlakyOutcome> => {
  const { endpoint, token, timeoutMs, fetchImpl } = query
  return askServer(
    {
      endpoint,
      path: '/v1/flaky',
      token,
      query: {
        limit: String(query.limit ?? 20),
        minScore: query.minScore?.toString(),
        owner: query.owner || undefined,
        quarantinedOnly: query.quarantinedOnly ? 'true' : undefined,
        withSignalOnly: wantsSignalOnly(query) ? 'true' : undefined,
      },
      timeoutMs,
      fetchImpl,
    },
    (response) => readFlaky(response, query),
  )
}

export const renderFlakyTable = (rows: readonly FlakyRow[], quarantinedOnly = false): string => {
  if (rows.length === 0) return quarantinedOnly ? 'No quarantined tests.' : 'No flaky tests.'
  const labels = rows.map((row) => printable(testLabel({ ...row, title: row.title.slice(0, 60) })))
  const width = Math.max(...labels.map((label) => label.length))
  return rows
    .map((row, index) => {
      const score = row.score.toFixed(2)
      const mark = row.quarantined ? ' [quarantined]' : ''
      const title = labels[index]!.padEnd(width)
      return `${score}  ${title}  ${printable(row.filePath)}${mark}  ${row.testIdentityId}`
    })
    .join('\n')
}

export const flakyCommand: CommandModule = {
  name: 'flaky',
  description: 'List the flaky tests for this project',
  register: (program, context) => {
    program
      .command('flaky')
      .description('List flaky tests, worst first')
      .option('--limit <n>', 'how many to show', '20')
      .option('--min-score <n>', 'only tests at or above this score')
      .option('--owner <owner>', 'restrict to a CODEOWNERS owner')
      .option('--quarantined', 'only tests that are quarantined', false)
      .option('--all', 'also tests that never failed and never needed a retry', false)
      .option('--json', 'machine-readable output', false)
      .option('--endpoint <url>', 'API endpoint (overrides FLAKEMETRY_ENDPOINT)')
      .option('--token <token>', 'read token (overrides FLAKEMETRY_TOKEN)')
      .action(
        async (options: {
          limit?: string
          minScore?: string
          owner?: string
          quarantined?: boolean
          all?: boolean
          json?: boolean
          endpoint?: string
          token?: string
        }) => {
          if (!options.json) context.noticeKeysWithoutEffect()
          const endpoint =
            options.endpoint ??
            context.env.FLAKEMETRY_ENDPOINT ??
            context.resolveConfig().config.endpoint
          const token = options.token ?? context.token
          if (!endpoint || !token) {
            process.stderr.write(
              'flakemetry: endpoint and token are required (set FLAKEMETRY_ENDPOINT and FLAKEMETRY_TOKEN)\n',
            )
            process.exitCode = 1
            return
          }

          const outcome = await fetchFlaky({
            endpoint,
            token,
            limit: Number(options.limit ?? 20),
            ...(options.minScore ? { minScore: Number(options.minScore) } : {}),
            ...(options.owner ? { owner: options.owner } : {}),
            quarantinedOnly: Boolean(options.quarantined),
            all: Boolean(options.all),
          })

          if (!outcome.ok) {
            if (options.json) {
              process.stdout.write(`${printableJson({ error: outcome.reason })}\n`)
            } else {
              process.stderr.write(`flakemetry: ${printable(outcome.reason)}\n`)
              if (outcome.hint) process.stderr.write(`  ${outcome.hint}\n`)
            }
            process.exitCode = 1
            return
          }

          process.stdout.write(
            options.json
              ? `${printableJson(outcome.rows, 2)}\n`
              : `${renderFlakyTable(outcome.rows, Boolean(options.quarantined))}\n`,
          )
        },
      )
  },
}
