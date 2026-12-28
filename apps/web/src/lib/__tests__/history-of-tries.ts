import type { TestStatus } from '@flakemetry/contracts'

import type { Try } from '../test-history'

export const tryOf = (index: number, status: TestStatus, over: Partial<Try> = {}): Try => ({
  executionId: `execution-${index}`,
  runId: `run-${index}`,
  commitSha: `${index}`.padStart(40, 'a').slice(-40),
  branch: 'main',
  startedAt: new Date(Date.UTC(2026, 10, 1, index)),
  status,
  attempt: 1,
  durationMs: 1000,
  durationKnown: true,
  errorMessage: status === 'fail' ? 'Server is down' : null,
  hasRca: false,
  hasSpans: false,
  hasArtifacts: false,
  ...over,
})
