import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'

const COMPOSE_FILE = resolve(import.meta.dirname, '../../deploy/compose/docker-compose.yml')
const SIGNING_SERVICES = ['api', 'worker', 'web']

const BASE = {
  WEB_DOMAIN: 'flakemetry.example.com',
  API_DOMAIN: 'api.flakemetry.example.com',
  AUTH_SECRET: 'auth-secret',
  AUTH_GITHUB_ID: 'github-id',
  AUTH_GITHUB_SECRET: 'github-secret',
  POSTGRES_PASSWORD: 'postgres-password',
}

const BUNDLED = {
  ARTIFACTS_DOMAIN: 'artifacts.flakemetry.example.com',
  MINIO_ROOT_USER: 'bundled-user',
  MINIO_ROOT_PASSWORD: 'bundled-password',
}

const OUTSIDE = {
  FLAKEMETRY_S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  FLAKEMETRY_S3_ACCESS_KEY_ID: 'outside-user',
  FLAKEMETRY_S3_SECRET_ACCESS_KEY: 'outside-password',
  FLAKEMETRY_BUNDLED_STORE: '0',
}

const render = (settings) => {
  const { status, stdout, stderr } = spawnSync(
    'docker',
    ['compose', '--env-file', '/dev/null', '-f', COMPOSE_FILE, 'config', '--format', 'json'],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...settings } },
  )
  return { status, stderr, services: status === 0 ? JSON.parse(stdout).services : undefined }
}

const signedFor = ({ services }) =>
  SIGNING_SERVICES.map((service) => {
    const { environment } = services[service]
    return [environment.FLAKEMETRY_S3_ENDPOINT, environment.FLAKEMETRY_S3_PUBLIC_ENDPOINT]
  })

describe('the object store of deploy/compose/docker-compose.yml', () => {
  it('is the bundled one, at ARTIFACTS_DOMAIN, unless something else is set', () => {
    const { services } = render({ ...BASE, ...BUNDLED })

    const bundled = `https://${BUNDLED.ARTIFACTS_DOMAIN}`
    assert.deepEqual(signedFor({ services }), Array(3).fill([bundled, bundled]))
    assert.equal(services.minio.scale, 1)
    assert.equal(services.createbuckets.scale, 1)
    assert.equal(services.minio.image, services.createbuckets.image)
    assert.equal(services.api.environment.FLAKEMETRY_S3_ACCESS_KEY_ID, BUNDLED.MINIO_ROOT_USER)
  })

  it('is FLAKEMETRY_S3_ENDPOINT when that is set, also for the links people open', () => {
    const rendered = render({
      ...BASE,
      ...BUNDLED,
      FLAKEMETRY_S3_ENDPOINT: OUTSIDE.FLAKEMETRY_S3_ENDPOINT,
    })

    assert.deepEqual(
      signedFor(rendered),
      Array(3).fill([OUTSIDE.FLAKEMETRY_S3_ENDPOINT, OUTSIDE.FLAKEMETRY_S3_ENDPOINT]),
    )
  })

  it('signs links for FLAKEMETRY_S3_PUBLIC_ENDPOINT when that is set too', () => {
    const publicEndpoint = 'https://files.example.com'
    const rendered = render({
      ...BASE,
      ...BUNDLED,
      ...OUTSIDE,
      FLAKEMETRY_S3_PUBLIC_ENDPOINT: publicEndpoint,
    })

    assert.deepEqual(
      signedFor(rendered),
      Array(3).fill([OUTSIDE.FLAKEMETRY_S3_ENDPOINT, publicEndpoint]),
    )
  })

  it('leaves the bundled store out when that is switched off', () => {
    const { status, stderr, services } = render({ ...BASE, ...BUNDLED, ...OUTSIDE })

    assert.equal(status, 0, stderr)
    assert.equal(services.minio.scale, 0)
    assert.equal(services.createbuckets.scale, 0)
    for (const service of SIGNING_SERVICES) {
      const { environment } = services[service]
      assert.equal(environment.FLAKEMETRY_S3_ACCESS_KEY_ID, OUTSIDE.FLAKEMETRY_S3_ACCESS_KEY_ID)
      assert.equal(
        environment.FLAKEMETRY_S3_SECRET_ACCESS_KEY,
        OUTSIDE.FLAKEMETRY_S3_SECRET_ACCESS_KEY,
      )
    }
  })

  for (const name of Object.keys(BUNDLED)) {
    it(`does not start without ${name}`, () => {
      const { status, stderr } = render({ ...BASE, ...BUNDLED, [name]: '' })

      assert.notEqual(status, 0)
      assert.match(stderr, new RegExp(`set ${name}`))
    })
  }

  it('keeps every default simple enough for Compose v2, which checks a nested ":?" too early', () => {
    const nested = readFileSync(COMPOSE_FILE, 'utf8')
      .split('\n')
      .filter((line) => /:-[^}]*\$\{[^}]*:\?/.test(line))

    assert.deepEqual(nested, [])
  })
})

describe('the logs of deploy/compose/docker-compose.yml', () => {
  const logOf = (settings) => {
    const { status, stderr, services } = render({ ...BASE, ...BUNDLED, ...settings })
    assert.equal(status, 0, stderr)
    return Object.entries(services).map(([name, { logging }]) => [name, logging])
  }

  it('are bounded for every service', () => {
    const services = logOf({})

    assert.equal(services.length, 8)
    for (const [name, logging] of services) {
      assert.deepEqual(
        logging,
        { driver: 'json-file', options: { 'max-size': '20m', 'max-file': '5' } },
        name,
      )
    }
  })

  it('keep what FLAKEMETRY_LOG_MAX_SIZE and FLAKEMETRY_LOG_MAX_FILES say', () => {
    const services = logOf({ FLAKEMETRY_LOG_MAX_SIZE: '100m', FLAKEMETRY_LOG_MAX_FILES: '10' })

    for (const [name, logging] of services) {
      assert.deepEqual(logging.options, { 'max-size': '100m', 'max-file': '10' }, name)
    }
  })
})

describe('the retention of deploy/compose/docker-compose.yml', () => {
  const daysFor = (settings) => {
    const { environment } = render({ ...BASE, ...BUNDLED, ...settings }).services.worker
    return [
      environment.FLAKEMETRY_EXECUTION_RETENTION_DAYS,
      environment.FLAKEMETRY_ARTIFACT_RETENTION_DAYS,
    ]
  }

  it('is 90 days for the executions and for their artifacts when nothing is set', () => {
    assert.deepEqual(daysFor({}), ['90', '90'])
  })

  it('is off for both with 0', () => {
    const off = {
      FLAKEMETRY_EXECUTION_RETENTION_DAYS: '0',
      FLAKEMETRY_ARTIFACT_RETENTION_DAYS: '0',
    }
    assert.deepEqual(daysFor(off), ['0', '0'])
  })
})
