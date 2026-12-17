import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const migrationsDir = join(packageDir, 'prisma', 'migrations')

export interface MigrationRehearsal {
  schema: string
  databaseUrl: string
  migrateToTheStateBefore: () => void
  migrateToTheLatest: () => void
  cleanUp: () => void
}

export const rehearseMigration = (migration: string, schemaPrefix: string): MigrationRehearsal => {
  const schema = `${schemaPrefix}_${randomUUID().slice(0, 8)}`
  const url = new URL(process.env.DATABASE_URL ?? '')
  url.searchParams.set('schema', schema)
  const databaseUrl = url.toString()
  const workdir = mkdtempSync(join(tmpdir(), 'flakemetry-migration-'))

  const deploy = (config: string): void => {
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--config', config], {
      cwd: packageDir,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  }

  return {
    schema,
    databaseUrl,
    migrateToTheStateBefore: () => {
      const earlier = join(workdir, 'migrations')
      for (const entry of readdirSync(migrationsDir)) {
        if (entry < migration || entry === 'migration_lock.toml') {
          cpSync(join(migrationsDir, entry), join(earlier, entry), { recursive: true })
        }
      }
      const config = join(workdir, 'prisma.config.mjs')
      writeFileSync(
        config,
        [
          'export default {',
          `  schema: ${JSON.stringify(join(packageDir, 'prisma', 'schema.prisma'))},`,
          `  migrations: { path: ${JSON.stringify(earlier)} },`,
          '  datasource: { url: process.env.DATABASE_URL },',
          '}',
          '',
        ].join('\n'),
      )
      deploy(config)
    },
    migrateToTheLatest: () => deploy(join(packageDir, 'prisma.config.ts')),
    cleanUp: () => rmSync(workdir, { recursive: true, force: true }),
  }
}
