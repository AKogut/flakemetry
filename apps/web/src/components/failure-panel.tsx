import { formatWhen } from '@/lib/format'

export interface FailurePoint {
  attempt: number
  commitSha: string
  startedAt: Date
  errorMessage: string | null
}

export const FailurePanel = ({ failure }: { failure: FailurePoint }) => (
  <div className="card">
    <div className="row-between" style={{ marginBottom: '0.75rem' }}>
      <strong>Failure</strong>
      <span className="muted" style={{ fontSize: '0.8rem' }}>
        attempt #{failure.attempt} · <span className="mono">{failure.commitSha.slice(0, 7)}</span> ·{' '}
        {formatWhen(failure.startedAt)}
      </span>
    </div>
    {failure.errorMessage ? (
      <div className="error-box mono">{failure.errorMessage}</div>
    ) : (
      <p className="muted" style={{ marginBottom: 0 }}>
        This execution recorded no error message.
      </p>
    )}
  </div>
)
