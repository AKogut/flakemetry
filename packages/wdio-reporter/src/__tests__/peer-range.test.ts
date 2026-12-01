import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const manifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as {
  dependencies: Record<string, string>
  peerDependencies: Record<string, string>
}

describe('the WebdriverIO versions this reporter can be installed with', () => {
  it('admits every major it was verified on', () => {
    expect(
      manifest.peerDependencies['@wdio/cli'],
      'the peer range is a promise to consumers; an automated bump narrowed another reporter twice',
    ).toBe('^9.0.0 || ^10.0.0')
  })

  it('takes the reporter base from the same majors', () => {
    expect(manifest.dependencies['@wdio/reporter']).toBe('^9.0.0 || ^10.0.0')
  })
})
