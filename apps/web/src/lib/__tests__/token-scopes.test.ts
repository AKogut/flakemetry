import { TOKEN_SCOPES } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import { SCOPES, shownScopes } from '../token-scopes'

describe('the scopes the token form offers', () => {
  it('are all the scopes there are, in the same order', () => {
    expect(SCOPES).toEqual(TOKEN_SCOPES)
  })
})

describe('shownScopes', () => {
  it('names every scope of a token', () => {
    expect(shownScopes(['ingest', 'quarantine'])).toBe('ingest, quarantine')
  })

  it('shows a token from before there were scopes as what the server takes it for', () => {
    expect(shownScopes([])).toBe('ingest')
  })
})
