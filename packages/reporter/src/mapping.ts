import type { SpanKind, TestStatus } from '@flakemetry/contracts'
import type { RecordedError, RecordedStep } from '@flakemetry/sdk'
import type { TestError, TestStep } from '@playwright/test/reporter'

export type PlaywrightStatus = 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted'

export const statusFromResult = (
  status: PlaywrightStatus,
  retry: number,
  expectedStatus: PlaywrightStatus = 'passed',
): TestStatus => {
  if (status === 'skipped' || status === 'interrupted') return 'skip'
  if (status === expectedStatus) return retry > 0 ? 'flaky' : 'pass'
  return 'fail'
}

export interface SuiteNode {
  type: string
  title: string
}

const spanKindFromCategory = (category: string): SpanKind => {
  if (category === 'test.step' || category === 'expect') return 'step'
  if (category === 'pw:api') return 'browser'
  return 'other'
}

const AFTER_THE_TEXT = String.raw`"(?= (?:locator|getBy\w+|frameLocator)\(|$)`
const TYPING = new RegExp(
  String.raw`^(Fill|Type|Insert) "(?!${AFTER_THE_TEXT})(?:[^]+?${AFTER_THE_TEXT}|[^]+")`,
)
const TYPING_BEFORE_1_53 =
  /^([^]*?\.(?:type|pressSequentially|insertText)|locator\.fill)\((?!\)$)[^]+/

const stepName = ({ category, title, subtitle }: TestStep): string => {
  if (category !== 'pw:api') return title
  const name = title.replace(TYPING, '$1 "[hidden]"').replace(TYPING_BEFORE_1_53, '$1([hidden])')
  return name !== title && subtitle ? `${name} ${subtitle}` : name
}

const COLOURS = String.raw`(?:\u001b\[\d+m)*`
const TYPING_IN_A_LOG = new RegExp(
  String.raw`(\n${COLOURS} *-\s+(?:elementHandle\.)?(?:fill|type)\(")[^]*?("\)${COLOURS}(?=\n${COLOURS} *(?:- |\d+ × |\n)|\s*$)|$)`,
  'g',
)
const CALL_LOG = 'Call log:'

const withoutTypedText = (text: string): string => {
  const log = text.indexOf(CALL_LOG)
  return log < 0
    ? text
    : text.slice(0, log) + text.slice(log).replace(TYPING_IN_A_LOG, '$1[hidden]$2')
}

export const recordedError = (error: TestError, unknown: string): RecordedError => ({
  type: error.value ?? undefined,
  message: withoutTypedText(error.message ?? unknown),
  stack: error.stack && withoutTypedText(error.stack),
})

export const mapSteps = (steps: readonly TestStep[]): RecordedStep[] => {
  const mapped: RecordedStep[] = []
  for (const step of steps) {
    if (step.category === 'attach') continue
    const children = mapSteps(step.steps ?? [])
    mapped.push({
      name: stepName(step),
      kind: spanKindFromCategory(step.category),
      startedAt: step.startTime,
      durationMs: Math.max(0, Math.round(step.duration)),
      status: step.error ? 'error' : 'ok',
      error: step.error ? recordedError(step.error, 'step error') : null,
      ...(children.length > 0 ? { children } : {}),
    })
  }
  return mapped
}

export const deriveSuite = (ancestors: readonly SuiteNode[]): string =>
  ancestors
    .filter((node) => node.type === 'describe' && node.title.length > 0)
    .map((node) => node.title)
    .join(' > ')
