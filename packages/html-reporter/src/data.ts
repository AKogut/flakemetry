export type Outcome = 'passed' | 'failed' | 'flaky' | 'skipped'

export type SpanKind = 'step' | 'http' | 'browser' | 'other'

export interface ReportLink {
  label: string
  url: string
}

export interface ReportCounts {
  passed: number
  failed: number
  flaky: number
  skipped: number
}

export interface ReportError {
  type?: string
  headline: string
  message: string
  stack?: string
}

export interface ReportSpan {
  name: string
  kind: SpanKind
  startMs: number
  durationMs: number
  parent?: number
  failed?: true
  error?: string
}

export interface ReportArtifact {
  name: string
  contentType: string
  href?: string
  missing?: string
}

export interface ReportTry {
  outcome: 'passed' | 'failed' | 'skipped'
  startMs?: number
  durationMs: number
  error?: ReportError
  spans?: ReportSpan[]
  spansLeftOut?: number
  artifacts?: ReportArtifact[]
}

export interface PastResult {
  run: number
  outcome: Outcome
  durationMs: number
  error?: number
}

export interface ReportTest {
  id: string
  file: string
  suite: string
  title: string
  label?: string
  source?: string
  outcome: Outcome
  durationMs: number
  otherTriesUnknown?: true
  cause?: number
  error?: string
  tries: ReportTry[]
  past?: PastResult[]
  unclearRuns?: number[]
  sameNameRuns?: number[]
  sameErrorBefore?: number
  similarErrorBefore?: number
}

export interface PastRun {
  startedAt: string
  commit?: string
  branch?: string
  failed: boolean
}

export interface RunFacts {
  passed: boolean
  startedAt?: string
  durationMs: number
  commit?: string
  branch?: string
  prNumber?: number
  files: number
  failedOutsideTests: boolean
  missingInputs: number
}

export interface ReportData {
  title: string
  generatedAt: string
  run: RunFacts
  counts: ReportCounts
  links: ReportLink[]
  notices: string[]
  causes: string[]
  tests: ReportTest[]
  pastRuns: PastRun[]
  pastErrors: string[]
}
