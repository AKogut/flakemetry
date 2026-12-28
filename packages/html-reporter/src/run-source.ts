import type {
  ArtifactRef,
  IngestResource,
  IngestRunBatch,
  IngestSpan,
  JunitExecution,
} from '@flakemetry/contracts'

export interface SourceExecution extends Omit<JunitExecution, 'startedAt'> {
  startedAt?: Date | string | null
  artifacts?: ArtifactRef[] | null
  spans?: IngestSpan[] | null
}

export interface SourceTry {
  executions: readonly SourceExecution[]
  resource?: IngestResource
  startedAt?: Date | null
  finishedAt?: Date | null
  didNotPass?: boolean
  rootDir?: string
  recordsTries?: boolean
}

export interface RunSource {
  name?: string
  tries: readonly SourceTry[]
}

export const sourceTryOf = (batch: IngestRunBatch, rootDir?: string): SourceTry => ({
  executions: batch.executions,
  resource: batch.resource,
  startedAt: batch.run.startedAt,
  finishedAt: batch.run.finishedAt,
  didNotPass: batch.run.status !== 'passed',
  recordsTries: true,
  ...(rootDir === undefined ? {} : { rootDir }),
})
