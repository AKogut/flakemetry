import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCACertificates } from 'node:tls'

const VERIFYING_MODES = ['verify-ca', 'verify-full']

export const verifiesCertificate = (databaseUrl: string | undefined): boolean =>
  URL.canParse(databaseUrl ?? '') &&
  VERIFYING_MODES.includes(new URL(databaseUrl ?? '').searchParams.get('sslmode') ?? '')

export const migrationUrl = (databaseUrl: string | undefined): string => {
  if (!databaseUrl || !verifiesCertificate(databaseUrl)) return databaseUrl ?? ''
  const url = new URL(databaseUrl)
  url.searchParams.set('sslmode', 'require')
  url.searchParams.set('sslaccept', 'strict')
  return url.toString()
}

export const trustTheSameCertificatesAsNode = (env: NodeJS.ProcessEnv): void => {
  if (env.SSL_CERT_FILE || !verifiesCertificate(env.DATABASE_URL)) return
  const file = join(mkdtempSync(join(tmpdir(), 'flakemetry-ca-')), 'ca.pem')
  writeFileSync(file, getCACertificates('default').join('\n'))
  env.SSL_CERT_FILE = file
}
