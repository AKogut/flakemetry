import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { composeServiceVariables } from './compose-services'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

const SOURCES = {
  api: ['apps/api', 'packages/db', 'packages/plugin-host', 'packages/storage'],
  worker: [
    'apps/worker',
    'packages/ai',
    'packages/db',
    'packages/notify',
    'packages/plugin-host',
    'packages/storage',
  ],
  web: ['apps/web', 'packages/db', 'packages/storage'],
}

type Service = keyof typeof SOURCES

const SERVICES = Object.keys(SOURCES) as Service[]
const SET_BY_THE_IMAGE = ['HOST', 'HOSTNAME', 'NODE_ENV', 'PORT']
const FALLBACKS_FOR_S3_KEYS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']
const READ_BY_MIGRATIONS_ONLY = ['SSL_CERT_FILE']
const NOT_A_SETTING = [...SET_BY_THE_IMAGE, ...FALLBACKS_FOR_S3_KEYS, ...READ_BY_MIGRATIONS_ONLY]

const sourceFiles = (workspace: string): string[] =>
  readdirSync(join(root, workspace, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.tsx?$/.test(path) && !path.includes('__tests__'))
    .map((path) => join(workspace, 'src', path))

const variablesReadBy = (service: Service): string[] => [
  ...new Set(
    SOURCES[service]
      .flatMap(sourceFiles)
      .flatMap((path) => [...read(path).matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)])
      .map((match) => match[1] as string)
      .filter((name) => !NOT_A_SETTING.includes(name)),
  ),
]

const COMPOSE_FILES = ['docker-compose.yml', 'deploy/compose/docker-compose.yml']
const CASES = COMPOSE_FILES.flatMap((file) => SERVICES.map((service) => ({ file, service })))

describe('a setting reaches the service that reads it', () => {
  it('finds the variables it is checking', () => {
    expect(variablesReadBy('api')).toContain('FLAKEMETRY_MAX_QUEUE_DEPTH')
    expect(variablesReadBy('worker')).toContain('FLAKEMETRY_OTLP_GRACE_MS')
    expect(variablesReadBy('web')).toContain('FLAKEMETRY_EXECUTION_RETENTION_DAYS')
    for (const service of SERVICES) {
      expect(variablesReadBy(service)).toContain('FLAKEMETRY_S3_PUBLIC_ENDPOINT')
    }
  })

  it.each(CASES)('$file passes on every variable $service reads', ({ file, service }) => {
    const passed = composeServiceVariables(read(file)).get(service)
    expect(passed, `no ${service} service found`).toBeDefined()
    expect(variablesReadBy(service).filter((name) => !passed?.has(name))).toEqual([])
  })

  it.each(COMPOSE_FILES)('%s gives the api the threshold that colours a badge', (file) => {
    expect(composeServiceVariables(read(file)).get('api')).toContain('FLAKEMETRY_FLAKY_THRESHOLD')
  })
})

describe('the Helm chart', () => {
  const template = (name: string): string => read(`deploy/helm/flakemetry/templates/${name}`)

  it.each(['FLAKEMETRY_EXECUTION_RETENTION_DAYS', 'FLAKEMETRY_ARTIFACT_RETENTION_DAYS'])(
    'shows the dashboard the %s the worker prunes by',
    (name) => {
      const setting = new RegExp(`name: ${name}\\n\\s+value: (.+)`)
      const worker = setting.exec(template('worker-deployment.yaml'))?.[1]

      expect(worker).toBeDefined()
      expect(setting.exec(template('web-deployment.yaml'))?.[1]).toBe(worker)
    },
  )

  it.each(SERVICES)(
    'has an autoscaler for %s, whose deployment leaves the replicas to it',
    (component) => {
      expect(template(`${component}-deployment.yaml`)).toContain(
        `if not .Values.${component}.autoscaling.enabled`,
      )
      expect(template(`${component}-hpa.yaml`)).toContain(`.Values.${component}.autoscaling`)
    },
  )
})
