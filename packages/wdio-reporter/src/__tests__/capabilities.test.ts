import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

import { findConfigFile, loadConfiguredCapabilities } from '../capabilities'

const cwd = '/repo'
const only =
  (...files: string[]) =>
  (path: string) =>
    files.includes(path)

describe('the config the runner loaded', () => {
  it('follows the path the CLI was given', () => {
    expect(
      findConfigFile(
        { 'config-path': 'config/wdio.android.conf.ts' },
        cwd,
        only('/repo/config/wdio.android.conf.ts'),
      ),
    ).toBe('/repo/config/wdio.android.conf.ts')
  })

  it('adds the extension the CLI would add', () => {
    expect(findConfigFile({ 'config-path': 'wdio.conf' }, cwd, only('/repo/wdio.conf.ts'))).toBe(
      '/repo/wdio.conf.ts',
    )
  })

  it('looks for the default names when the CLI was given none', () => {
    expect(findConfigFile({}, cwd, only('/repo/wdio.conf.mjs'))).toBe('/repo/wdio.conf.mjs')
    expect(findConfigFile(undefined, cwd, only())).toBeUndefined()
  })

  it('reads the capabilities the config declares, keeping their order', async () => {
    const imported: string[] = []
    const capabilities = await loadConfiguredCapabilities(
      { 'config-path': 'wdio.conf.ts' },
      cwd,
      async (specifier) => {
        imported.push(specifier)
        return {
          config: { capabilities: [{ platformName: 'Android' }, 'odd', { platformName: 'iOS' }] },
        }
      },
      only('/repo/wdio.conf.ts'),
    )
    expect(imported).toEqual([pathToFileURL(resolve('/repo/wdio.conf.ts')).href])
    expect(capabilities).toEqual([{ platformName: 'Android' }, {}, { platformName: 'iOS' }])
  })

  it('reads a config exported as default', async () => {
    const capabilities = await loadConfiguredCapabilities(
      {},
      cwd,
      async () => ({ default: { config: { capabilities: [{}, {}] } } }),
      only('/repo/wdio.conf.js'),
    )
    expect(capabilities).toHaveLength(2)
  })

  it('gives up quietly, so a config it cannot read only costs the variant', async () => {
    const failing = async () => {
      throw new Error('Cannot find module')
    }
    await expect(
      loadConfiguredCapabilities({}, cwd, failing, only('/repo/wdio.conf.ts')),
    ).resolves.toBeNull()
    await expect(
      loadConfiguredCapabilities(
        {},
        cwd,
        async () => ({ config: { capabilities: { a: {}, b: {} } } }),
        only('/repo/wdio.conf.ts'),
      ),
    ).resolves.toBeNull()
    await expect(loadConfiguredCapabilities({}, cwd, failing, only())).resolves.toBeNull()
  })
})
