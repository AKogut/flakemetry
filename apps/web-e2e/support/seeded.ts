import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const AUTH_DIR = join(import.meta.dirname, '..', '.auth')
export const SEEDED_FILE = join(AUTH_DIR, 'seeded.json')

export interface Account {
  name: string
  email: string
  role: 'owner' | 'member'
  storageState: string
}

export const OWNER: Account = {
  name: 'Olena Owner',
  email: 'owner@e2e.flakemetry.test',
  role: 'owner',
  storageState: join(AUTH_DIR, 'owner.json'),
}

export const MEMBER: Account = {
  name: 'Marko Member',
  email: 'member@e2e.flakemetry.test',
  role: 'member',
  storageState: join(AUTH_DIR, 'member.json'),
}

export const SEEDED_TITLES = {
  quarantined: 'logs in with valid credentials',
  flaky: 'completes payment with saved card',
  regression: 'creates an order via api',
  stable: 'logs out and clears the session',
} as const

export type SeededRole = keyof typeof SEEDED_TITLES

export interface SeededTest {
  title: string
  path: string
}

export interface Seeded {
  project: string
  tests: Record<SeededRole, SeededTest>
  trace: { path: string; executionId: string }
}

export const readSeeded = (): Seeded => JSON.parse(readFileSync(SEEDED_FILE, 'utf8')) as Seeded
