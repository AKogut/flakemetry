import { formatExecutionDuration, formatWhen } from '@/lib/format'
import { errorHead, wholeError } from '@/lib/run-tests'
import type { FailureNeighbours, Try } from '@/lib/test-history'

import { AppLink } from './app-link'
import { OUTCOME_WORD } from './outcome-strip'

const Step = ({
  to,
  label,
  tryHref,
}: {
  to: Try | null
  label: string
  tryHref: (executionId: string) => string
}) =>
  to ? (
    <AppLink href={tryHref(to.executionId)} scroll={false} className="filter-tab">
      {label}
    </AppLink>
  ) : (
    <span className="filter-tab" data-off="true">
      {label}
    </span>
  )

export const ChosenTry = ({
  chosen,
  neighbours,
  tryHref,
  runHref,
  traceHref,
}: {
  chosen: Try
  neighbours: FailureNeighbours
  tryHref: (executionId: string) => string
  runHref: string
  traceHref: string
}) => {
  const failed = chosen.status === 'fail'
  const { place, total, earlier, later } = neighbours
  const whole = wholeError(chosen.errorMessage)
  const head = errorHead(chosen.errorMessage)
  return (
    <section className="card" aria-labelledby="chosen-try">
      <div className="card-head">
        <h2 className="card-title" id="chosen-try">
          {failed ? 'Failure' : `This try ${OUTCOME_WORD[chosen.status]}`}
        </h2>
        {total > 1 || (total === 1 && !failed) ? (
          <nav className="steps" aria-label="Failures of this test" data-live="">
            {place > 0 ? (
              <span className="muted">
                {place} of {total}
              </span>
            ) : null}
            <Step to={earlier} label="Earlier" tryHref={tryHref} />
            <Step to={later} label="Later" tryHref={tryHref} />
          </nav>
        ) : null}
      </div>
      <p className="muted card-note try-facts">
        <span>attempt #{chosen.attempt}</span>
        <span>{formatExecutionDuration(chosen)}</span>
        <span>
          <AppLink href={runHref} className="link mono">
            {chosen.commitSha.slice(0, 7)}
          </AppLink>{' '}
          on <span className="mono">{chosen.branch}</span>
        </span>
        <span>{formatWhen(chosen.startedAt)}</span>
        {chosen.hasSpans || chosen.hasArtifacts ? (
          <AppLink href={traceHref} className="link">
            {chosen.hasSpans ? 'Open the trace' : 'Open the artifacts'}
          </AppLink>
        ) : null}
      </p>
      {whole ? (
        <div className="error-box mono try-error" tabIndex={whole === head ? undefined : 0}>
          {whole}
        </div>
      ) : failed ? (
        <p className="muted card-note">This execution recorded no error message.</p>
      ) : null}
    </section>
  )
}
