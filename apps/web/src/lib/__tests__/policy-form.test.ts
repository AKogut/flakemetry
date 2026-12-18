import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { POLICY_FIELDS, type PolicyField } from '@flakemetry/contracts'
import { describe, expect, it } from 'vitest'

import { readPolicy } from '../policy-form'

const web = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(web, path), 'utf8')

const actions = read('src/lib/actions/policy.ts')
const page = read('src/app/projects/[projectId]/settings/policy/page.tsx')

const policyAction = actions.slice(
  actions.indexOf('export const updateProjectPolicy'),
  actions.indexOf('persistProjectPolicy(prisma'),
)

const fieldsTheActionReads = [
  ...policyAction.matchAll(/(?:numberField|tristateField)\(formData, '([A-Za-z]+)'/g),
].map((match) => match[1] ?? '')

const inputsOnThePage = new Set(
  [...page.matchAll(/name="([A-Za-z]+)"/g)].map((match) => match[1] ?? ''),
)

describe('the policy form', () => {
  it('reads the fields it is meant to be checking', () => {
    expect(fieldsTheActionReads.length).toBeGreaterThan(10)
    expect(
      fieldsTheActionReads.every((field) => (POLICY_FIELDS as readonly string[]).includes(field)),
    ).toBe(true)
  })

  it('has an input for every field the save action reads', () => {
    const missing = fieldsTheActionReads.filter((field) => !inputsOnThePage.has(field))

    expect(
      missing,
      'the action stores null for a field with no input, clearing it on every save',
    ).toEqual([])
  })
})

const blank = Object.fromEntries(POLICY_FIELDS.map((field) => [field, null])) as Record<
  PolicyField,
  null
>

describe('readPolicy', () => {
  it('takes a form where everything is inherited', () => {
    expect(readPolicy(blank)).toEqual({ input: blank })
  })

  it('takes the values a person may set', () => {
    const values = { ...blank, flakyThreshold: 0.75, minSamples: 8, quarantineEnabled: true }
    expect(readPolicy(values)).toEqual({ input: values })
  })

  it.each([
    ['flakyThreshold', 1.5, 'Flaky threshold cannot be more than 1.'],
    ['flakyThreshold', -1, 'Flaky threshold cannot be less than 0.'],
    ['flakyThreshold', Number.NaN, 'Flaky threshold has to be a number.'],
    ['minSamples', 0, 'Minimum samples cannot be less than 1.'],
    ['minSamples', 2.5, 'Minimum samples has to be a whole number.'],
    ['minSamples', Number.NaN, 'Minimum samples has to be a whole number.'],
    ['minSamples', 1e20, 'Minimum samples cannot be more than 2,147,483,647.'],
    [
      'aiDailyTokenBudget',
      3_000_000_000,
      'Daily LLM token budget cannot be more than 2,147,483,647.',
    ],
  ] as const)('refuses %s of %s and names the field', (field, value, error) => {
    expect(readPolicy({ ...blank, [field]: value })).toEqual({ errors: [error] })
  })

  it('names every field that is wrong', () => {
    expect(readPolicy({ ...blank, flakyThreshold: 2, minSamples: 0 })).toEqual({
      errors: ['Flaky threshold cannot be more than 1.', 'Minimum samples cannot be less than 1.'],
    })
  })
})
