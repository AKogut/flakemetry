import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createPrismaClient, deleteExecutions, executionsWithIds } from '../index'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const migrationsDir = join(packageDir, 'prisma', 'migrations')
const hasDb = Boolean(process.env.DATABASE_URL)
const MIGRATION = '20261130120000_rca_report_outlives_execution'
const SIGNATURES = 200

const schema = `rca_migration_${randomUUID().slice(0, 8)}`
const databaseUrl = (): string => {
  const url = new URL(process.env.DATABASE_URL ?? '')
  url.searchParams.set('schema', schema)
  return url.toString()
}

const deploy = (config: string): void => {
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--config', config], {
    cwd: packageDir,
    env: { ...process.env, DATABASE_URL: databaseUrl() },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

const migrateToTheStateBefore = (workdir: string): void => {
  const earlier = join(workdir, 'migrations')
  for (const entry of readdirSync(migrationsDir)) {
    if (entry < MIGRATION || entry === 'migration_lock.toml') {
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
}

interface ReportRow {
  id: string
  execution_id: string | null
  execution_started_at: Date | null
  started_at: Date | null
  signature_id: string
  summary: string
  llm_model: string
  token_cost: number
  created_at: Date
}

describe.skipIf(!hasDb)('the migration that lets a report outlive its execution', () => {
  const workdir = hasDb ? mkdtempSync(join(tmpdir(), 'rca-migration-')) : ''
  const prisma = createPrismaClient(hasDb ? databaseUrl() : undefined)
  let before: Omit<ReportRow, 'execution_started_at' | 'started_at'>[] = []
  let first: { id: string; started_at: Date }[] = []
  let projectId = ''

  beforeAll(async () => {
    migrateToTheStateBefore(workdir)

    const [tenant] = await prisma.$queryRaw<{ org_id: string; project_id: string }[]>`
      WITH org AS (
        INSERT INTO org (id, name, slug) VALUES (gen_random_uuid(), 'Acme', 'acme') RETURNING id
      )
      INSERT INTO project (id, org_id, name, slug)
      SELECT gen_random_uuid(), org.id, 'Web', 'web' FROM org
      RETURNING org_id, id AS project_id
    `
    if (!tenant) throw new Error('no tenant')
    projectId = tenant.project_id
    const { org_id: orgId } = tenant

    await prisma.$executeRaw`
      INSERT INTO test_identity (id, org_id, project_id, fingerprint, file_path, suite, title)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, 'fp-' || n, 'e2e/cart.spec.ts', 'cart', 'test ' || n
      FROM generate_series(1, 10) AS n
    `
    await prisma.$executeRaw`
      INSERT INTO run (id, org_id, project_id, idempotency_key, commit_sha, branch, ci_provider, trigger, status, started_at)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, 'run-' || n, 'abc1234', 'main', 'github_actions', 'push', 'failed', timestamp '2026-09-01 00:00:00' + n * interval '7 days'
      FROM generate_series(0, 2) AS n
    `
    await prisma.$executeRaw`
      INSERT INTO error_cluster (id, org_id, project_id, label, known_issue_ref)
      VALUES (gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, 'timeouts', 'JIRA-42')
    `
    await prisma.$executeRaw`
      INSERT INTO error_signature (id, org_id, project_id, normalized_hash, sample_message, stack_template, cluster_id)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, 'sig-' || n, 'Timeout ' || n, '', CASE WHEN n % 5 = 0 THEN (SELECT id FROM error_cluster) END
      FROM generate_series(1, ${SIGNATURES}::int) AS n
    `
    await prisma.$executeRaw`
      INSERT INTO test_execution (id, org_id, project_id, run_id, test_identity_id, status, duration_ms, error_message, error_signature_id, started_at)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, run.id,
             identities.ids[1 + sig.n % 10],
             'fail', 100, 'Timeout', sig.id, run.started_at + sig.n * interval '1 second'
      FROM (SELECT id, row_number() OVER (ORDER BY normalized_hash) AS n FROM error_signature) AS sig
      CROSS JOIN run
      CROSS JOIN (SELECT array_agg(id ORDER BY fingerprint) AS ids FROM test_identity) AS identities
    `
    await prisma.$executeRaw`
      INSERT INTO rca_report (id, org_id, project_id, execution_id, signature_id, summary, likely_cause, suggested_action, confidence, similar_past, llm_model, token_cost, created_at)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, oldest.id, sig.id, 'summary of ' || sig.normalized_hash, 'a race', 'wait for it', 0.7, '[]'::jsonb, 'claude-test', 120, oldest.started_at + interval '1 minute'
      FROM error_signature AS sig
      CROSS JOIN LATERAL (
        SELECT id, started_at FROM test_execution WHERE error_signature_id = sig.id ORDER BY started_at LIMIT 1
      ) AS oldest
    `
    await prisma.$executeRaw`
      INSERT INTO rca_report (id, org_id, project_id, execution_id, signature_id, summary, likely_cause, suggested_action, confidence, similar_past, llm_model, token_cost, created_at)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${projectId}::uuid, newest.id, sig.id, 'Known issue JIRA-42', 'tracked', 'Follow JIRA-42.', 1, '[]'::jsonb, 'known-issue', 0, newest.started_at + interval '1 minute'
      FROM error_signature AS sig
      CROSS JOIN LATERAL (
        SELECT id, started_at FROM test_execution WHERE error_signature_id = sig.id ORDER BY started_at DESC LIMIT 1
      ) AS newest
      WHERE sig.cluster_id IS NOT NULL
    `
    await prisma.$executeRaw`INSERT INTO "user" (id, email) VALUES (gen_random_uuid(), 'reviewer@example.com')`
    await prisma.$executeRaw`
      INSERT INTO rca_feedback (id, org_id, project_id, report_id, user_id, verdict, correction)
      SELECT gen_random_uuid(), report.org_id, report.project_id, report.id, (SELECT id FROM "user"), 'helpful', 'the price service is slow'
      FROM rca_report AS report WHERE report.llm_model = 'claude-test'
    `

    before = await prisma.$queryRaw<typeof before>`
      SELECT id, execution_id, signature_id, summary, llm_model, token_cost, created_at
      FROM rca_report ORDER BY id
    `
    first = await prisma.$queryRaw<typeof first>`
      SELECT execution.id, execution.started_at
      FROM rca_report AS report JOIN test_execution AS execution ON execution.id = report.execution_id
      WHERE report.llm_model = 'claude-test' ORDER BY execution.id
    `

    deploy(join(packageDir, 'prisma.config.ts'))
  }, 180_000)

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await prisma.$disconnect()
    rmSync(workdir, { recursive: true, force: true })
  })

  it('applies on top of a populated database and changes no report', async () => {
    const applied = await prisma.$queryRaw<{ migration_name: string; finished: boolean }[]>`
      SELECT migration_name, finished_at IS NOT NULL AS finished FROM _prisma_migrations
      WHERE migration_name = ${MIGRATION}
    `
    const after = await prisma.$queryRaw<typeof before>`
      SELECT id, execution_id, signature_id, summary, llm_model, token_cost, created_at
      FROM rca_report ORDER BY id
    `

    expect(applied).toEqual([{ migration_name: MIGRATION, finished: true }])
    expect(before).toHaveLength(SIGNATURES + SIGNATURES / 5)
    expect(after).toEqual(before)
  })

  it('copies the start of the failure each report was written for onto the report', async () => {
    const [counts] = await prisma.$queryRaw<{ missing: number; mismatched: number }[]>`
      SELECT count(*) FILTER (WHERE report.execution_started_at IS NULL)::int AS missing,
             count(*) FILTER (WHERE report.execution_started_at IS DISTINCT FROM execution.started_at)::int AS mismatched
      FROM rca_report AS report JOIN test_execution AS execution ON execution.id = report.execution_id
    `

    expect(counts).toEqual({ missing: 0, mismatched: 0 })
  })

  it('keeps every report and its feedback when retention prunes the failures they were written for', async () => {
    const pruned = await deleteExecutions(
      prisma,
      executionsWithIds(first.map((execution) => execution.id)),
    )

    const orphaned = await prisma.$queryRaw<ReportRow[]>`
      SELECT id, execution_id, execution_started_at FROM rca_report
      WHERE llm_model = 'claude-test' ORDER BY execution_started_at
    `
    const [left] = await prisma.$queryRaw<{ reports: number; feedback: number }[]>`
      SELECT (SELECT count(*) FROM rca_report)::int AS reports,
             (SELECT count(*) FROM rca_feedback)::int AS feedback
    `

    expect(pruned).toBe(SIGNATURES)
    expect(left).toEqual({ reports: before.length, feedback: SIGNATURES })
    expect(orphaned.every((report) => report.execution_id === null)).toBe(true)
    expect(orphaned.map((report) => report.execution_started_at)).toEqual(
      first.map((execution) => execution.started_at).sort((a, b) => a.getTime() - b.getTime()),
    )
  })

  it('still removes every report with its project', async () => {
    await prisma.$executeRaw`DELETE FROM project WHERE id = ${projectId}::uuid`

    const [left] = await prisma.$queryRaw<{ reports: number }[]>`
      SELECT count(*)::int AS reports FROM rca_report
    `
    expect(left).toEqual({ reports: 0 })
  })
})
