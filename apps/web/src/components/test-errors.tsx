import type { TestStatus } from '@flakemetry/contracts'
import { errorHeadline } from '@flakemetry/core'

import { formatWhen } from '@/lib/format'
import type { TestError, Try } from '@/lib/test-history'

import { AppLink } from './app-link'

const CELL = 3
const STEP = 4
const HEIGHT = 14

const Places = ({ history, tries }: { history: readonly Try[]; tries: readonly Try[] }) => {
  const failed = new Set(tries.map((point) => point.executionId))
  const width = history.length * STEP - (STEP - CELL)
  const bars = (own: boolean): string =>
    history
      .map((point, index) =>
        failed.has(point.executionId) === own
          ? own
            ? `M${index * STEP} 0h${CELL}v${HEIGHT}h-${CELL}z`
            : `M${index * STEP} ${HEIGHT - 3}h${CELL}v3h-${CELL}z`
          : '',
      )
      .join('')
  return (
    <svg
      className="outcomes"
      width={width}
      height={HEIGHT}
      viewBox={`0 0 ${width} ${HEIGHT}`}
      aria-hidden="true"
    >
      <path className={'skip' satisfies TestStatus} opacity={0.5} d={bars(false)} />
      <path className={'fail' satisfies TestStatus} d={bars(true)} />
    </svg>
  )
}

export const TestErrors = ({
  errors,
  history,
  chosen,
  tryHref,
}: {
  errors: readonly TestError[]
  history: readonly Try[]
  chosen: string | undefined
  tryHref: (executionId: string) => string
}) => (
  <section className="card" aria-labelledby="test-errors">
    <h2 className="card-title" id="test-errors">
      {errors.length === 1 ? 'One error' : `${errors.length} different errors`}
    </h2>
    <p className="muted card-note">
      {errors.length === 1
        ? 'Every failure in this history has the same error, so look for one cause.'
        : 'Failures with the same error are counted together. The marks show which tries they were.'}
    </p>
    <ul className="test-errors">
      {errors.map((error) => (
        <li
          key={error.key}
          data-current={error.tries.some((point) => point.executionId === chosen)}
        >
          <AppLink href={tryHref(error.latest.executionId)} scroll={false} className="mono">
            {(error.message && errorHeadline(error.message)?.slice(0, 240)) ||
              'No error message was recorded'}
          </AppLink>
          <span className="muted">
            {error.tries.length === 1 ? 'once' : `${error.tries.length} times`}, last on{' '}
            {formatWhen(error.latest.startedAt)}
          </span>
          <Places history={history} tries={error.tries} />
        </li>
      ))}
    </ul>
  </section>
)
