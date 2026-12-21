import type { TokenScope } from '@flakemetry/contracts'

export const SCOPE_MEANING: Readonly<Record<TokenScope, string>> = {
  ingest: 'send runs and their artifacts. This is all a CI job needs to report.',
  read: 'read runs, tests and scores through the API and the command line.',
  quarantine:
    'quarantine and release tests. That can hide a real failure, so keep it out of ordinary CI jobs.',
}

export const SCOPES = Object.keys(SCOPE_MEANING) as TokenScope[]

export const shownScopes = (scopes: readonly string[]): string =>
  (scopes.length > 0 ? scopes : ['ingest']).join(', ')
