import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'

const COMPOSE_FILE = resolve(import.meta.dirname, '../../docker-compose.yml')
const { PATH, HOME } = process.env

const servicesOf = (settings) => {
  const { status, stdout, stderr } = spawnSync(
    'docker',
    [
      'compose',
      '--env-file',
      '/dev/null',
      '--profile',
      '*',
      '-f',
      COMPOSE_FILE,
      'config',
      '--format',
      'json',
    ],
    { encoding: 'utf8', env: { PATH, HOME, AUTH_SECRET: 'x', ...settings } },
  )
  assert.equal(status, 0, stderr)
  return JSON.parse(stdout).services
}

const storeOf = (settings) => {
  const services = servicesOf(settings)
  return ['api', 'worker', 'web'].map((service) => {
    const { environment } = services[service]
    return [
      environment.FLAKEMETRY_S3_ENDPOINT,
      environment.FLAKEMETRY_S3_ACCESS_KEY_ID,
      environment.FLAKEMETRY_S3_SECRET_ACCESS_KEY,
    ]
  })
}

describe('the object store of docker-compose.yml', () => {
  it('is the bundled one, with its keys, when nothing is set', () => {
    const bundled = ['http://minio:9000', 'flakemetry', 'flakemetry123']
    assert.deepEqual(storeOf({}), Array(3).fill(bundled))
  })

  it('follows the names of the bundled store', () => {
    const settings = { MINIO_ROOT_USER: 'bundled-user', MINIO_ROOT_PASSWORD: 'bundled-password' }
    const bundled = ['http://minio:9000', 'bundled-user', 'bundled-password']
    assert.deepEqual(storeOf(settings), Array(3).fill(bundled))
  })

  it('is another one, with its own keys, when they are set', () => {
    const outside = ['https://account.r2.cloudflarestorage.com', 'outside-user', 'outside-password']
    const settings = {
      FLAKEMETRY_S3_ENDPOINT: outside[0],
      FLAKEMETRY_S3_ACCESS_KEY_ID: outside[1],
      FLAKEMETRY_S3_SECRET_ACCESS_KEY: outside[2],
    }
    assert.deepEqual(storeOf(settings), Array(3).fill(outside))
  })
})

describe('the logs of docker-compose.yml', () => {
  it('are bounded for every service, those of the observability profile too', () => {
    const services = Object.entries(servicesOf({}))

    assert.equal(services.length, 10)
    for (const [name, { logging }] of services) {
      assert.deepEqual(
        logging,
        { driver: 'json-file', options: { 'max-size': '20m', 'max-file': '5' } },
        name,
      )
    }
  })

  it('keep what FLAKEMETRY_LOG_MAX_SIZE and FLAKEMETRY_LOG_MAX_FILES say', () => {
    const services = servicesOf({ FLAKEMETRY_LOG_MAX_SIZE: '5m', FLAKEMETRY_LOG_MAX_FILES: '2' })

    assert.deepEqual(services.api.logging.options, { 'max-size': '5m', 'max-file': '2' })
  })
})
