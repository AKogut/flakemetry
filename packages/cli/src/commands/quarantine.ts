import { describeAnswer } from '@flakemetry/sdk'

import { printable, printableJson } from '../printable'
import type { CommandModule } from '../registry'
import { askServer, NOT_FROM_FLAKEMETRY, readAnswer } from '../server-request'

export type QuarantineDecision = 'quarantined' | 'released' | 'auto'

export interface QuarantineRequest {
  endpoint: string
  token: string
  testIdentityId: string
  decision: QuarantineDecision
  reason?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export type QuarantineOutcome =
  | { ok: true; quarantined: boolean; override: string | null; changed: boolean }
  | { ok: false; reason: string; hint?: string }

const readQuarantine = async (response: Response, token: string): Promise<QuarantineOutcome> => {
  if (response.status === 403) {
    return {
      ok: false,
      reason: 'the token is valid but not allowed to change quarantine state',
      // Its own scope on purpose: quarantining stops a test failing the build, so an
      // ingest token pasted into every CI job does not get to make that call.
      hint: 'create a token with the "quarantine" scope under Settings → Ingest tokens',
    }
  }
  if (response.status === 401) {
    return { ok: false, reason: 'the token was rejected', hint: 'check FLAKEMETRY_TOKEN' }
  }
  if (response.status === 404) {
    return { ok: false, reason: 'no such test in this project' }
  }
  if (!response.ok) {
    return { ok: false, reason: await describeAnswer(response, token) }
  }

  const body = (await readAnswer(response)) as {
    quarantined?: boolean
    override?: string | null
    changed?: boolean
  } | null
  if (typeof body?.quarantined !== 'boolean') return { ok: false, ...NOT_FROM_FLAKEMETRY }

  return {
    ok: true,
    quarantined: body.quarantined,
    override: body.override ?? null,
    changed: Boolean(body.changed),
  }
}

export const setQuarantineState = async (
  request: QuarantineRequest,
): Promise<QuarantineOutcome> => {
  const { endpoint, token, testIdentityId, decision, reason, timeoutMs, fetchImpl } = request
  return askServer(
    {
      endpoint,
      path: `/v1/tests/${encodeURIComponent(testIdentityId)}/quarantine`,
      token,
      json: { decision, ...(reason ? { reason } : {}) },
      timeoutMs,
      fetchImpl,
    },
    (response) => readQuarantine(response, token),
  )
}

export const describeQuarantine = (outcome: Extract<QuarantineOutcome, { ok: true }>): string => {
  if (outcome.override === null) {
    return 'handed back to the scorer — it decides from the next run'
  }
  return outcome.quarantined
    ? 'quarantined — the scorer will not release it until you hand it back'
    : 'released — the scorer will not quarantine it again until you hand it back'
}

export const quarantineCommand: CommandModule = {
  name: 'quarantine',
  description: 'Quarantine a test, release it, or hand it back to the scorer',
  register: (program, context) => {
    program
      .command('quarantine')
      .description('Quarantine a test so it stops failing the build')
      .argument('<testIdentityId>', 'the test identity id')
      .option('--release', 'release the test instead of quarantining it', false)
      .option('--auto', 'hand the test back to the scorer', false)
      .option('--reason <text>', 'why, shown beside the test')
      .option('--json', 'machine-readable output', false)
      .option('--endpoint <url>', 'API endpoint (overrides FLAKEMETRY_ENDPOINT)')
      .option('--token <token>', 'token with the quarantine scope (overrides FLAKEMETRY_TOKEN)')
      .action(
        async (
          testIdentityId: string,
          options: {
            release?: boolean
            auto?: boolean
            reason?: string
            json?: boolean
            endpoint?: string
            token?: string
          },
        ) => {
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

          if (options.release && options.auto) {
            process.stderr.write('flakemetry: pass one of --release or --auto, not both\n')
            process.exitCode = 1
            return
          }

          const decision: QuarantineDecision = options.auto
            ? 'auto'
            : options.release
              ? 'released'
              : 'quarantined'

          const outcome = await setQuarantineState({
            endpoint,
            token,
            testIdentityId,
            decision,
            ...(options.reason ? { reason: options.reason } : {}),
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
              ? `${printableJson(outcome)}\n`
              : `flakemetry: ${describeQuarantine(outcome)}\n`,
          )
        },
      )
  },
}
