import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

export interface KnownViolation {
  page: string
  rule: string
  reason: string
}

export const KNOWN_VIOLATIONS: KnownViolation[] = []

const BLOCKING_IMPACTS = new Set(['serious', 'critical'])

interface Violation {
  id: string
  impact?: string | null
  help: string
  nodes: { target: unknown[] }[]
}

const describe = (violation: Violation): string =>
  `${violation.id} (${violation.impact}): ${violation.help} at ${violation.nodes
    .map((node) => node.target.join(' '))
    .join(', ')}`

export const expectNoBlockingViolations = async (page: Page, pageName: string): Promise<void> => {
  await expect(page).toHaveTitle(/\S/)
  const { violations } = await new AxeBuilder({ page }).analyze()
  const blocking = violations.filter((violation) => BLOCKING_IMPACTS.has(violation.impact ?? ''))
  const known = KNOWN_VIOLATIONS.filter((entry) => entry.page === pageName)
  const isKnown = (violation: Violation) => known.some((entry) => entry.rule === violation.id)

  expect(
    blocking.filter((violation) => !isKnown(violation)).map(describe),
    'serious or critical accessibility violations',
  ).toEqual([])
  expect(
    known
      .filter((entry) => !blocking.some((violation) => violation.id === entry.rule))
      .map((entry) => entry.rule),
    'known violations that no longer happen, so they can leave KNOWN_VIOLATIONS',
  ).toEqual([])
}
