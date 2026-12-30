import { describe, expect, it } from 'vitest'

import { testLabel } from '../test-label'

describe('testLabel', () => {
  it.each([
    [{ title: 'logs in' }, 'logs in'],
    [{ title: 'logs in', params: null, variant: null }, 'logs in'],
    [{ title: 'logs in', params: {} }, 'logs in'],
    [{ title: 'logs in', params: { variant: 'webkit' } }, 'logs in · webkit'],
    [
      { title: 'logs in', params: { browser: 'firefox', tries: 2 } },
      'logs in · browser="firefox", tries=2',
    ],
    [
      { title: 'logs in', params: { user: { role: 'admin' }, variant: 'webkit' } },
      'logs in · user={"role":"admin"}, webkit',
    ],
    [
      {
        title: 'logs in',
        params: { 'test.params_hash': '4933f423e829ec80', password: '[REDACTED]' },
      },
      'logs in · password="[REDACTED]", 4933f423',
    ],
  ])('names %j', (test, label) => {
    expect(testLabel(test)).toBe(label)
  })

  it('uses the variant alone when a server sends no parameters', () => {
    expect(testLabel({ title: 'logs in', variant: 'webkit' })).toBe('logs in · webkit')
  })

  it('cuts long parameters and keeps the title', () => {
    const label = testLabel({ title: 'parses', params: { variant: 'x'.repeat(5000) } })

    expect(label).toBe(`parses · ${'x'.repeat(120)}…`)
  })

  it('does not cut a character in half', () => {
    const label = testLabel({ title: 'parses', params: { variant: `${'x'.repeat(119)}😀y` } })

    expect(label).toBe(`parses · ${'x'.repeat(119)}…`)
  })
})
