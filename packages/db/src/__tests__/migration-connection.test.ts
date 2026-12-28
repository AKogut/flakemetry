import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rootCertificates } from 'node:tls'

import { describe, expect, it } from 'vitest'

import {
  migrationUrl,
  trustTheSameCertificatesAsNode,
  verifiesCertificate,
} from '../migration-connection'

const BASE = 'postgresql://u:p%40ss@db:5432/flakemetry?schema=tenant_a'

describe('migrationUrl', () => {
  it.each(['verify-full', 'verify-ca'])('makes the migration engine verify for %s', (mode) => {
    const url = new URL(migrationUrl(`${BASE}&sslmode=${mode}`))

    expect(url.searchParams.get('sslmode')).toBe('require')
    expect(url.searchParams.get('sslaccept')).toBe('strict')
    expect(url.searchParams.get('schema')).toBe('tenant_a')
    expect(url.password).toBe('p%40ss')
  })

  it('does not let the URL turn the verification off again', () => {
    const url = new URL(migrationUrl(`${BASE}&sslmode=verify-full&sslaccept=accept_invalid_certs`))

    expect(url.searchParams.getAll('sslaccept')).toEqual(['strict'])
  })

  it.each([BASE, `${BASE}&sslmode=require`, `${BASE}&sslmode=disable`, 'not a url'])(
    'leaves %s as it is',
    (url) => {
      expect(verifiesCertificate(url)).toBe(false)
      expect(migrationUrl(url)).toBe(url)
    },
  )

  it('has no URL to give without DATABASE_URL', () => {
    expect(migrationUrl(undefined)).toBe('')
  })
})

describe('trustTheSameCertificatesAsNode', () => {
  it('writes every certificate Node trusts to one file for the engine', () => {
    const env: NodeJS.ProcessEnv = { DATABASE_URL: `${BASE}&sslmode=verify-full` }

    trustTheSameCertificatesAsNode(env)

    const file = readFileSync(env.SSL_CERT_FILE ?? '', 'utf8')
    expect(file.match(/-----BEGIN CERTIFICATE-----/g)?.length).toBeGreaterThanOrEqual(
      rootCertificates.length,
    )
    expect(file).toContain(rootCertificates[0])
  })

  it('keeps a file the operator chose', () => {
    const own = join(mkdtempSync(join(tmpdir(), 'own-ca-')), 'own.pem')
    writeFileSync(own, 'mine')
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: `${BASE}&sslmode=verify-full`,
      SSL_CERT_FILE: own,
    }

    trustTheSameCertificatesAsNode(env)

    expect(env.SSL_CERT_FILE).toBe(own)
  })

  it('changes nothing when the URL does not ask to verify', () => {
    const env: NodeJS.ProcessEnv = { DATABASE_URL: BASE }

    trustTheSameCertificatesAsNode(env)

    expect(env.SSL_CERT_FILE).toBeUndefined()
  })
})
