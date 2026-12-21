import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { HardProject } from './hard-names'
import type { RunKind, SeededRun } from './runs'

export const AUTH_DIR = join(import.meta.dirname, '..', '.auth')
export const SEEDED_FILE = join(AUTH_DIR, 'seeded.json')

export interface Account {
  name: string
  email: string
  role: 'owner' | 'member' | 'viewer'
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

export const VIEWER: Account = {
  name: 'Vira Viewer',
  email: 'viewer@e2e.flakemetry.test',
  role: 'viewer',
  storageState: join(AUTH_DIR, 'viewer.json'),
}

export const SEEDED_TITLES = {
  quarantined: 'logs in with valid credentials',
  flaky: 'completes payment with saved card',
  regression: 'creates an order via api',
  stable: 'logs out and clears the session',
} as const

export type SeededRole = keyof typeof SEEDED_TITLES

export const FULL_HISTORY = 60

export const ADDED_TESTS = {
  once: {
    title: 'opens the storefront in a fresh browser',
    suite: 'storefront',
    filePath: 'e2e/storefront/first-visit.spec.ts',
  },
  full: {
    title: 'keeps the basket across a reload',
    suite: 'cart',
    filePath: 'e2e/cart/reload.spec.ts',
  },
} as const

export type AddedRole = keyof typeof ADDED_TESTS

export interface SeededTest {
  title: string
  path: string
}

export interface Seeded {
  project: string
  tests: Record<SeededRole, SeededTest>
  added: Record<AddedRole, SeededTest>
  trace: { path: string; executionId: string; testMs: number; runPath: string }
  browserTrace: { path: string }
  runsProject: string
  runs: Record<RunKind, SeededRun>
  hard: HardProject
}

export const readSeeded = (): Seeded => JSON.parse(readFileSync(SEEDED_FILE, 'utf8')) as Seeded
