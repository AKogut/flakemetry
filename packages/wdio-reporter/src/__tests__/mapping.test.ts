import { describe, expect, it } from 'vitest'

import {
  capabilityLabel,
  resolveVariant,
  shardOf,
  summarizeError,
  workerIdempotencyKey,
  workerOutputFile,
} from '../mapping'

const chrome = { browserName: 'chrome' }
const firefox = { browserName: 'firefox' }
const android = {
  platformName: 'Android',
  'appium:deviceName': 'Pixel 8',
  'appium:automationName': 'UiAutomator2',
}
const ios = { platformName: 'iOS', 'appium:deviceName': 'iPhone 15' }

describe('the variant of a capability', () => {
  it('leaves a config with one capability without a variant, so its identities stay', () => {
    expect(resolveVariant({ cid: '0-0', requested: android, configured: [android] })).toBe(
      undefined,
    )
  })

  it('names each capability of a config that runs several', () => {
    const configured = [android, ios, chrome]
    expect(
      ['0-0', '1-3', '2-1'].map((cid) =>
        resolveVariant({ cid, requested: configured[Number(cid[0])], configured }),
      ),
    ).toEqual(['Android Pixel 8', 'iOS iPhone 15', 'chrome'])
  })

  it('uses an explicit flakemetry:variant, even with one capability', () => {
    const named = { ...android, 'flakemetry:variant': 'android-34' }
    expect(resolveVariant({ cid: '0-0', requested: named, configured: [named] })).toBe('android-34')
    expect(resolveVariant({ cid: '0-0', requested: named, configured: null })).toBe('android-34')
  })

  it('reads the explicit variant from the config when the session dropped it', () => {
    const named = { ...chrome, 'flakemetry:variant': 'narrow' }
    expect(resolveVariant({ cid: '1-0', requested: chrome, configured: [firefox, named] })).toBe(
      'narrow',
    )
  })

  it('tells apart two capabilities that would read the same', () => {
    const configured = [
      chrome,
      { ...chrome, 'goog:chromeOptions': { args: ['--window-size=390,844'] } },
    ]
    expect(
      ['0-0', '1-0'].map((cid) => resolveVariant({ cid, requested: chrome, configured })),
    ).toEqual(['chrome (1)', 'chrome (2)'])
  })

  it('has no variant when the capabilities of the config could not be read', () => {
    expect(resolveVariant({ cid: '1-0', requested: firefox, configured: null })).toBe(undefined)
  })

  it('has none for a multiremote run, whose worker drives every browser at once', () => {
    expect(
      resolveVariant({
        cid: '0-0',
        requested: chrome,
        configured: [chrome, firefox],
        multiremote: true,
      }),
    ).toBe(undefined)
  })

  it('reads capabilities wrapped in alwaysMatch and the legacy deviceName', () => {
    expect(
      capabilityLabel({ alwaysMatch: { platformName: 'Android', deviceName: 'emulator-5554' } }),
    ).toBe('Android emulator-5554')
    expect(
      capabilityLabel({
        platformName: 'Android',
        browserName: 'Chrome',
        'appium:deviceName': 'Pixel 8',
      }),
    ).toBe('Android Chrome')
  })

  it('numbers a capability that names nothing', () => {
    expect(resolveVariant({ cid: '1-0', requested: {}, configured: [chrome, {}] })).toBe(
      'capability 2',
    )
  })
})

describe('one batch per worker', () => {
  const none = (): boolean => false

  it('writes each worker to its own file', () => {
    expect(workerOutputFile('flakemetry-results.json', '0-0', none)).toBe(
      'flakemetry-results-0-0.json',
    )
    expect(workerOutputFile('out/results.json', '1-12', none)).toBe('out/results-1-12.json')
    expect(workerOutputFile('out/results', '2-0', none)).toBe('out/results-2-0')
  })

  it('gives a spec file run again under the same worker id a file of its own', () => {
    const written = new Set(['out/results-0-0.json', 'out/results-0-0-retry1.json'])
    expect(workerOutputFile('out/results.json', '0-0', (path) => written.has(path))).toBe(
      'out/results-0-0-retry2.json',
    )
    expect(workerOutputFile('out/results.json', '0-1', (path) => written.has(path))).toBe(
      'out/results-0-1.json',
    )
  })

  it('gives each worker its own idempotency key, within the length the contract allows', () => {
    expect(workerIdempotencyKey('github_actions-123-1-shard2', '1-0')).toBe(
      'github_actions-123-1-shard2-w1-0',
    )
    const long = workerIdempotencyKey('k'.repeat(128), '10-200')
    expect(long).toHaveLength(128)
    expect(long.endsWith('-w10-200')).toBe(true)
  })

  it('reads the shard of a sharded WebdriverIO run', () => {
    expect(shardOf({ current: 2, total: 4 })).toEqual({ current: 2, total: 4 })
    expect(shardOf({ current: 1, total: 1 })).toBeNull()
    expect(shardOf(undefined)).toBeNull()
  })
})

describe('the error a failure arrives with', () => {
  it('keeps the whole message up to the stack, so two assertions do not share a signature', () => {
    const failure = summarizeError(
      {
        name: 'Error',
        message:
          'Expect $(`#title`) to have text\n\nExpected: "Welcome"\nReceived: "Sign in"\n    at Context.<anonymous> (login.e2e.ts:12:5)',
        stack: 'Error: Expect …\n    at Context.<anonymous> (login.e2e.ts:12:5)',
      },
      'test failed',
    )
    expect(failure.message).toBe(
      'Expect $(`#title`) to have text\n\nExpected: "Welcome"\nReceived: "Sign in"',
    )
    expect(failure.type).toBe('Error')
    expect(failure.stack).toContain('login.e2e.ts:12:5')
  })

  it('strips the colours WebdriverIO puts into a diff', () => {
    expect(summarizeError({ message: '\u001b[31mexpected\u001b[39m 1' }, 'x').message).toBe(
      'expected 1',
    )
  })

  it('says something when a failure has no message', () => {
    expect(summarizeError(undefined, 'test failed')).toEqual({
      type: null,
      message: 'test failed',
      stack: null,
    })
  })
})
