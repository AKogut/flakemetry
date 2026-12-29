import { firstIssue, otlpTraceRequestSchema } from '@flakemetry/contracts'
import type { OtlpStaging, PrismaClient } from '@flakemetry/db'

import { authenticateToken, hasScope } from './auth'
import { emptyRefusals, planTraces, refusalMessage, refusedSpans } from './otlp-traces'
import type { Admission } from './routes/deps'
import { apiMetrics } from './telemetry'
import type { TrustProxy } from './trust-proxy'

export interface TracesPartialSuccess {
  rejectedSpans: string
  errorMessage: string
}

export type TracesOutcome =
  | { kind: 'unauthenticated' }
  | { kind: 'forbidden' }
  | { kind: 'refused'; status: number; reason: string; retryAfterMs: number }
  | { kind: 'invalid'; problem: string }
  | { kind: 'accepted'; partialSuccess?: TracesPartialSuccess }

export type AcceptTraces = (token: string | null, body: unknown) => Promise<TracesOutcome>

export interface AcceptTracesDeps {
  prisma: PrismaClient
  staging: OtlpStaging
  maxSpansPerTrace: number
  admit: (projectId: string) => Promise<Admission>
  admitStaging: () => Promise<Admission>
}

export interface AddressRefusal {
  message: string
  retryAfterMs: number
}

export interface OtlpIngest {
  acceptTraces: AcceptTraces
  refuseAddress: (address: string) => Promise<AddressRefusal | null>
  countFailedAuth: (address: string) => Promise<void>
  trustProxy: TrustProxy
  maxMessageBytes: number
}

declare module 'fastify' {
  interface FastifyInstance {
    otlpIngest: OtlpIngest
  }
}

const refusedBy = (admission: Extract<Admission, { ok: false }>): TracesOutcome => ({
  kind: 'refused',
  status: admission.status,
  reason: admission.reason,
  retryAfterMs: admission.retryAfterMs,
})

export const createAcceptTraces =
  (deps: AcceptTracesDeps): AcceptTraces =>
  async (token, body) => {
    const project = await authenticateToken(deps.prisma, token)
    if (!project) return { kind: 'unauthenticated' }
    if (!hasScope(project, 'ingest')) return { kind: 'forbidden' }

    const admission = await deps.admit(project.projectId)
    if (!admission.ok) return refusedBy(admission)

    const parsedRequest = otlpTraceRequestSchema.safeParse(body)
    if (!parsedRequest.success) {
      const problem = firstIssue(parsedRequest.error, 'malformed OTLP payload')
      return { kind: 'invalid', problem }
    }

    const carriesSpans = parsedRequest.data.resourceSpans.some((resourceSpans) =>
      resourceSpans.scopeSpans.some((scopeSpans) => scopeSpans.spans.length > 0),
    )
    if (!carriesSpans) return { kind: 'accepted' }

    const plan = planTraces(parsedRequest.data)
    if (!plan.ok) return { kind: 'invalid', problem: plan.problem }

    if (plan.traces.some((trace) => !trace.input.whole)) {
      const staged = await deps.admitStaging()
      if (!staged.ok) return refusedBy(staged)
    }

    const refusals = emptyRefusals(plan.unaddressed)
    for (const trace of plan.traces) {
      const outcome = await deps.staging.receive({
        orgId: project.orgId,
        projectId: project.projectId,
        ...trace.input,
      })
      if (outcome.kind === 'enqueued') {
        apiMetrics.runsAccepted.add(trace.input.whole?.parts.length ?? 1)
        apiMetrics.executionsAccepted.add(trace.executions)
      } else if (outcome.kind === 'staged') {
        apiMetrics.spansStaged.add(outcome.staged)
        refusals.excess += outcome.excess
      } else {
        refusals.late[outcome.state] += outcome.late
      }
    }

    const refused = refusedSpans(refusals)
    if (refused === 0) return { kind: 'accepted' }
    apiMetrics.spansRefused.add(refused)
    return {
      kind: 'accepted',
      partialSuccess: {
        rejectedSpans: String(refused),
        errorMessage: refusalMessage(refusals, deps.maxSpansPerTrace),
      },
    }
  }
