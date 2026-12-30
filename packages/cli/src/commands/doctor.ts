import { type ConfigKeyWithoutEffect, TOKEN_SCOPES } from '@flakemetry/contracts'

import { describeKeysWithoutEffect, redactToken } from '../config-loader'
import { printableJson, printableLines } from '../printable'
import type { CommandModule } from '../registry'
import { addressOf, WRONG_ENDPOINT } from '../server-request'

export type CheckStatus = 'ok' | 'warn' | 'fail'

export interface Check {
  name: string
  status: CheckStatus
  detail: string
  keys?: ConfigKeyWithoutEffect[]
}

export interface DoctorParams {
  endpoint?: string | null
  token?: string | null
  configPath?: string | null
  configError?: string | null
  withoutEffect?: ConfigKeyWithoutEffect[]
  fetchImpl?: typeof fetch
}

const configCheck = (params: DoctorParams): Check => {
  if (params.configError) return { name: 'config', status: 'fail', detail: params.configError }
  if (params.configPath)
    return { name: 'config', status: 'ok', detail: `found ${params.configPath}` }
  return {
    name: 'config',
    status: 'warn',
    detail: 'no flakemetry.yml — endpoint and token must come from the environment',
  }
}

interface ScopeWording {
  granted: string
  missing: string
  whenMissing: CheckStatus
}

const SCOPE_WORDING: Record<(typeof TOKEN_SCOPES)[number], ScopeWording> = {
  ingest: {
    granted: 'uploads are allowed',
    missing: 'not granted — uploads will be refused',
    whenMissing: 'warn',
  },
  read: {
    granted: 'queries are allowed',
    missing: 'not granted — queries will be refused',
    whenMissing: 'warn',
  },
  quarantine: {
    granted: 'quarantine is allowed',
    missing: 'not granted — only flakemetry quarantine needs it',
    whenMissing: 'ok',
  },
}

const REQUEST_TIMEOUT_MS = 10_000

type TokenScopes = string[] | 'rejected' | 'absent' | { unread: string }

const scopesIn = (text: string): unknown => {
  try {
    return (JSON.parse(text) as { scopes?: unknown } | null)?.scopes
  } catch {
    return undefined
  }
}

const tokenScopes = async (
  fetchImpl: typeof fetch,
  address: string,
  token: string,
): Promise<TokenScopes> => {
  try {
    const response = await fetchImpl(address, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (response.status === 401) return 'rejected'
    if (response.status === 404) return 'absent'
    if (!response.ok) return { unread: `the server answered ${response.status}` }
    const scopes = scopesIn(await response.text())
    if (!Array.isArray(scopes)) return { unread: 'the answer does not list the scopes' }
    return scopes.filter((scope): scope is string => typeof scope === 'string')
  } catch (error) {
    return { unread: error instanceof Error ? error.message : String(error) }
  }
}

export const runDoctor = async (params: DoctorParams): Promise<Check[]> => {
  const checks: Check[] = []
  const fetchImpl = params.fetchImpl ?? fetch

  checks.push(configCheck(params))

  const keys = params.withoutEffect ?? []
  const withoutEffect = describeKeysWithoutEffect({ configPath: params.configPath ?? null, keys })
  if (withoutEffect)
    checks.push({ name: 'config keys', status: 'warn', detail: withoutEffect, keys })

  if (!params.endpoint) {
    checks.push({ name: 'endpoint', status: 'fail', detail: 'not set (FLAKEMETRY_ENDPOINT)' })
    return checks
  }
  const [healthAddress, tokenAddress, flakyAddress] = [
    addressOf(params.endpoint, '/health'),
    addressOf(params.endpoint, '/v1/token'),
    addressOf(params.endpoint, '/v1/flaky', { limit: '1' }),
  ]
  if (!healthAddress || !tokenAddress || !flakyAddress) {
    const detail = `${params.endpoint} is not an http or https address, ${WRONG_ENDPOINT.hint}`
    checks.push({ name: 'endpoint', status: 'fail', detail })
    return checks
  }
  checks.push({ name: 'endpoint', status: 'ok', detail: params.endpoint })

  try {
    const health = await fetchImpl(healthAddress, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    checks.push(
      health.ok
        ? { name: 'reachable', status: 'ok', detail: `answered ${health.status}` }
        : { name: 'reachable', status: 'fail', detail: `answered ${health.status}` },
    )
  } catch (error) {
    checks.push({
      name: 'reachable',
      status: 'fail',
      detail: error instanceof Error ? error.message : String(error),
    })
    return checks
  }

  if (!params.token) {
    checks.push({ name: 'token', status: 'fail', detail: 'not set (FLAKEMETRY_TOKEN)' })
    return checks
  }
  checks.push({ name: 'token', status: 'ok', detail: `present (${redactToken(params.token)})` })

  const scopes = await tokenScopes(fetchImpl, tokenAddress, params.token)
  if (scopes === 'rejected') {
    checks.push({ name: 'token scopes', status: 'fail', detail: 'the token was rejected' })
    return checks
  }
  if (Array.isArray(scopes)) {
    for (const scope of TOKEN_SCOPES) {
      const wording = SCOPE_WORDING[scope]
      const granted = scopes.includes(scope)
      checks.push({
        name: `${scope} scope`,
        status: granted ? 'ok' : wording.whenMissing,
        detail: granted ? wording.granted : wording.missing,
      })
    }
    return checks
  }
  if (scopes !== 'absent') {
    checks.push({
      name: 'token scopes',
      status: 'warn',
      detail: `could not be read: ${scopes.unread}`,
    })
    return checks
  }

  try {
    const probe = await fetchImpl(flakyAddress, {
      headers: { authorization: `Bearer ${params.token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (probe.status === 401) {
      checks.push({ name: 'read scope', status: 'fail', detail: 'the token was rejected' })
    } else if (probe.status === 403) {
      // Not a broken token — a token created for something else. Saying "invalid" would send
      // someone off to rotate a credential that is working perfectly.
      checks.push({
        name: 'read scope',
        status: 'warn',
        detail:
          'valid token without the read scope — queries will be refused; this server cannot say whether uploads are allowed',
      })
    } else if (probe.ok) {
      checks.push({ name: 'read scope', status: 'ok', detail: 'queries are allowed' })
    } else {
      checks.push({ name: 'read scope', status: 'warn', detail: `answered ${probe.status}` })
    }
  } catch (error) {
    checks.push({
      name: 'read scope',
      status: 'warn',
      detail: error instanceof Error ? error.message : String(error),
    })
  }

  return checks
}

const SYMBOL: Record<CheckStatus, string> = { ok: '✓', warn: '!', fail: '✗' }

export const renderChecks = (checks: readonly Check[]): string =>
  checks
    .map((check) => `${SYMBOL[check.status]} ${check.name}: ${printableLines(check.detail)}`)
    .join('\n')

export const worstStatus = (checks: readonly Check[]): CheckStatus =>
  checks.some((check) => check.status === 'fail')
    ? 'fail'
    : checks.some((check) => check.status === 'warn')
      ? 'warn'
      : 'ok'

export const doctorCommand: CommandModule = {
  name: 'doctor',
  description: 'Diagnose configuration and connectivity',
  register: (program, context) => {
    program
      .command('doctor')
      .description('Check the configuration, the endpoint and what the token is allowed to do')
      .option('--json', 'machine-readable output', false)
      .action(async (options: { json?: boolean }) => {
        const { resolved, error } = context.tryResolveConfig()
        const checks = await runDoctor({
          endpoint: context.env.FLAKEMETRY_ENDPOINT ?? resolved?.config.endpoint,
          token: context.token,
          configPath: resolved?.configPath,
          configError: error,
          withoutEffect: resolved?.withoutEffect,
        })

        process.stdout.write(
          options.json ? `${printableJson(checks, 2)}\n` : `${renderChecks(checks)}\n`,
        )

        // A warning is not a failure: a token that can upload but not query is a perfectly
        // valid CI setup, and exiting non-zero would break the pipeline that has it.
        if (worstStatus(checks) === 'fail') process.exitCode = 1
      })
  },
}
