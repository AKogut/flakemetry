import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

describe('published images', () => {
  const dockerfile = read('Dockerfile')
  const stages = new Map(
    dockerfile
      .split(/^(?=FROM )/m)
      .map((stage) => [/ AS (\w+)$/m.exec(stage)?.[1] ?? '', stage] as const),
  )
  const lineage = (target: string): string => {
    const stage = stages.get(target) ?? ''
    const parent = /^FROM (\w+) AS /.exec(stage)?.[1]
    return parent ? `${lineage(parent)}${stage}` : stage
  }

  it.each(['api', 'worker', 'migrate'])('start %s from pruned output, not the build', (target) => {
    expect(dockerfile).toContain(`FROM runtime AS ${target}\n`)
    expect(lineage(target)).not.toContain('pnpm install')
  })

  it.each(['api', 'worker', 'web', 'migrate'])('run %s as a user without privileges', (target) => {
    const users = lineage(target).match(/^USER .*$/gm) ?? []

    expect(users.at(-1)).toBe('USER 1000:1000')
  })

  it.each(['api', 'worker', 'web', 'migrate'])('leave package managers out of %s', (target) => {
    expect(lineage(target)).toContain('RUN rm -r /usr/local/lib/node_modules/npm')
    expect(lineage(target)).not.toContain('npm install')
  })

  it('keep the build-time auth placeholder out of image config', () => {
    expect(dockerfile).not.toMatch(/^ENV AUTH_SECRET/m)
    expect(dockerfile).toContain('RUN AUTH_SECRET=build-time-placeholder corepack pnpm turbo')
  })

  it('leave the Prisma CLI and tsx out of the services and in the migrate image', () => {
    const db = JSON.parse(read('packages/db/package.json')) as {
      optionalDependencies: Record<string, string>
    }

    expect(Object.keys(db.optionalDependencies).sort()).toEqual(['prisma', 'tsx'])
    expect(dockerfile).toContain('@flakemetry/api deploy --legacy --prod --no-optional')
    expect(dockerfile).toContain('@flakemetry/worker deploy --legacy --prod --no-optional')
    expect(dockerfile).toContain('@flakemetry/db deploy --legacy --prod /prod/migrate')
  })

  it('let the migrate image take the command of older compose files and charts', () => {
    expect(stages.get('migrate')).toContain('deploy/migrate/corepack /usr/local/bin/corepack')
  })
})

describe('production deployments', () => {
  it('migrate the single-host stack without loading demo data', () => {
    const compose = read('deploy/compose/docker-compose.yml')
    const service = compose.slice(compose.indexOf('\n  migrate:'), compose.indexOf('\n  api:'))

    expect(service).toContain('node_modules/.bin/prisma migrate deploy')
    expect(service).not.toContain('seed')
  })

  it('migrate the Helm release without loading demo data', () => {
    const job = read('deploy/helm/flakemetry/templates/migrate-job.yaml')

    expect(job).toContain('node_modules/.bin/prisma migrate deploy')
    expect(job).not.toContain('seed')
  })

  it('keep the demo data in the quickstart, which uses the image default', () => {
    const dockerfile = read('Dockerfile')
    const compose = read('docker-compose.yml')
    const service = compose.slice(compose.indexOf('\n  migrate:'), compose.indexOf('\n  api:'))

    expect(dockerfile).toContain('prisma/seed.ts')
    expect(service).not.toContain('command:')
  })
})
