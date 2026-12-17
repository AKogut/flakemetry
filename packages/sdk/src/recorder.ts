import {
  type ArtifactRef,
  type CiProvider,
  type IngestExecution,
  type IngestRunBatch,
  type IngestSpan,
  type JsonRecord,
  MAX_SPANS_PER_EXECUTION,
  MAX_VARIANT_LENGTH,
  recordedRunSchema,
  type RunStatus,
  type RunTrigger,
  type SpanKind,
  type SpanStatus,
  type TestStatus,
} from '@flakemetry/contracts'

import { CONVENTIONS_VERSION } from './conventions'
import { computeFingerprint, hashParams } from './fingerprint'
import { type PartLimits, planParts, takeExecutions } from './parts'

export interface RunContext {
  project: string
  commitSha: string
  branch: string
  ciProvider: CiProvider
  trigger: RunTrigger
  ciRunId?: string | null
  prNumber?: number | null
  shardIndex?: number | null
  shardTotal?: number | null
  variant?: string | null
}

export interface RecordedError {
  type?: string | null
  message: string
  stack?: string | null
}

export interface RecordedStep {
  name: string
  kind: SpanKind
  startedAt: Date
  durationMs: number
  status?: SpanStatus
  error?: RecordedError | null
  attributes?: JsonRecord | null
  children?: RecordedStep[]
}

export interface RecordedTest {
  filePath: string
  suite: string
  title: string
  params?: JsonRecord | null
  variant?: string | null
  status: TestStatus
  attempt?: number
  retryOfIndex?: number | null
  startedAt: Date
  durationMs: number
  error?: RecordedError | null
  artifacts?: ArtifactRef[] | null
  attributes?: JsonRecord | null
  steps?: RecordedStep[] | null
}

export interface RecordedTestWithIdentity extends RecordedTest {
  fingerprint: string
  paramsHash: string | null
}

export interface RecorderPart {
  idempotencyKey: string
  recorder: TestRunRecorder
}

const UNTITLED = '(no title)'

const textOrNull = (value: unknown): string | null => (value == null ? null : String(value))

const usableError = (
  error: RecordedError | null | undefined,
  fallback: string,
): RecordedError | null => {
  if (!error) return null
  const message = textOrNull(error.message) ?? ''
  return {
    type: textOrNull(error.type),
    message: message.trim().length > 0 ? message : fallback,
    stack: textOrNull(error.stack),
  }
}

const usableDuration = (durationMs: number): number =>
  Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0

const usableDate = (date: Date, fallback: Date | null): Date =>
  Number.isNaN(date.getTime()) ? (fallback ?? new Date()) : date

const usableArtifact = (artifact: ArtifactRef): ArtifactRef => ({
  ...artifact,
  name: artifact.name || 'attachment',
  contentType: artifact.contentType || 'application/octet-stream',
})

const usableStep = (step: RecordedStep, testStartedAt: Date): RecordedStep => {
  const startedAt = usableDate(step.startedAt, testStartedAt)
  return {
    ...step,
    name: step.name || UNTITLED,
    startedAt,
    durationMs: usableDuration(step.durationMs),
    error: usableError(step.error, 'step failed'),
    children: step.children?.map((child) => usableStep(child, startedAt)),
  }
}

const usableTest = (test: RecordedTest, runStartedAt: Date | null): RecordedTest => {
  const startedAt = usableDate(test.startedAt, runStartedAt)
  return {
    ...test,
    title: test.title || UNTITLED,
    startedAt,
    durationMs: usableDuration(test.durationMs),
    error: usableError(test.error, 'test failed'),
    artifacts: test.artifacts?.map(usableArtifact),
    steps: test.steps?.map((step) => usableStep(step, startedAt)),
  }
}

export class TestRunRecorder {
  private readonly tests: RecordedTestWithIdentity[] = []
  private runStartedAt: Date | null = null
  private runFinishedAt: Date | null = null
  private runStatus: RunStatus = 'running'

  constructor(readonly context: RunContext) {}

  startRun(startedAt: Date): void {
    this.runStartedAt = startedAt
  }

  record(recorded: RecordedTest): RecordedTestWithIdentity {
    const test = usableTest(recorded, this.runStartedAt)
    const variant = [this.context.variant, test.variant].filter(Boolean).join('/')
    const params = variant ? { ...test.params, variant } : test.params
    const paramsHash = hashParams(params)
    const fingerprint = computeFingerprint({
      filePath: test.filePath,
      suite: test.suite,
      title: test.title,
      paramsHash,
    })
    const enriched: RecordedTestWithIdentity = { ...test, params, fingerprint, paramsHash }
    this.tests.push(enriched)
    return enriched
  }

  finishRun(status: RunStatus, finishedAt: Date): void {
    this.runStatus = status
    this.runFinishedAt = finishedAt
  }

  get recorded(): readonly RecordedTestWithIdentity[] {
    return this.tests
  }

  split(idempotencyKey: string, limits?: PartLimits): RecorderPart[] {
    const { ciRunId } = this.context
    const run = { idempotencyKey, ciRunId, status: this.runStatus, executions: this.tests }
    const parts = planParts(run, limits)
    if (parts.length === 1) return [{ idempotencyKey, recorder: this }]
    return parts.map((part) => {
      const recorder = new TestRunRecorder({ ...this.context, ciRunId: part.ciRunId })
      recorder.runStartedAt = this.runStartedAt ?? this.tests[0]?.startedAt ?? null
      recorder.runFinishedAt = this.runFinishedAt
      recorder.runStatus = part.status
      recorder.tests.push(...takeExecutions(this.tests, part.indices))
      return { idempotencyKey: part.idempotencyKey, recorder }
    })
  }

  private flattenSteps(
    steps: readonly RecordedStep[],
    execIndex: number,
  ): { caseSpanId: string; spans: IngestSpan[] } {
    const caseSpanId = `x${execIndex}c`
    const spans: IngestSpan[] = []
    let counter = 0
    const walk = (nodes: readonly RecordedStep[], parentSpanId: string): void => {
      for (const node of nodes) {
        if (spans.length >= MAX_SPANS_PER_EXECUTION) return
        const spanId = `x${execIndex}s${counter++}`
        spans.push({
          spanId,
          parentSpanId,
          name: node.name,
          kind: node.kind,
          status: node.status ?? (node.error ? 'error' : 'ok'),
          startedAt: node.startedAt,
          durationMs: Math.round(node.durationMs),
          attributes: node.attributes ?? undefined,
          error: node.error ?? undefined,
        })
        if (node.children && node.children.length > 0) walk(node.children, spanId)
      }
    }
    walk(steps, caseSpanId)
    return { caseSpanId, spans }
  }

  private toExecution(test: RecordedTestWithIdentity, execIndex: number): IngestExecution {
    const tree =
      test.steps && test.steps.length > 0 ? this.flattenSteps(test.steps, execIndex) : null
    return {
      filePath: test.filePath,
      suite: test.suite,
      title: test.title,
      params: test.params ?? undefined,
      status: test.status,
      attempt: test.attempt ?? 1,
      retryOfIndex: test.retryOfIndex ?? undefined,
      startedAt: test.startedAt,
      durationMs: test.durationMs,
      error: test.error ?? undefined,
      artifacts: test.artifacts ?? undefined,
      attributes: test.attributes ?? undefined,
      spanId: tree?.caseSpanId,
      spans: tree && tree.spans.length > 0 ? tree.spans : undefined,
    }
  }

  toIngestBatch(idempotencyKey: string): IngestRunBatch {
    const startedAt = this.runStartedAt ?? this.tests[0]?.startedAt ?? new Date(0)
    return recordedRunSchema.parse({
      contractVersion: CONVENTIONS_VERSION,
      idempotencyKey,
      resource: {
        ciProvider: this.context.ciProvider,
        ciRunId: this.context.ciRunId ?? undefined,
        commitSha: this.context.commitSha,
        branch: this.context.branch,
        prNumber: this.context.prNumber ?? undefined,
        trigger: this.context.trigger,
        shardIndex: this.context.shardIndex ?? undefined,
        shardTotal: this.context.shardTotal ?? undefined,
        variant: this.context.variant?.slice(0, MAX_VARIANT_LENGTH) ?? undefined,
      },
      run: {
        status: this.runStatus,
        startedAt,
        finishedAt: this.runFinishedAt ?? undefined,
      },
      executions: this.tests.map((test, index) => this.toExecution(test, index)),
    })
  }
}
