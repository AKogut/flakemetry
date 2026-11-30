import type { RcaGetResult } from '@flakemetry/contracts'
import type { KnownIssueSource } from '@flakemetry/queries'

import { submitRcaFeedback } from '@/lib/actions/rca'

import { type RcaOccurrenceContext, RcaOccurrenceNote } from './rca-occurrence'
import { RcaSource } from './rca-source'

const percent = (value: number): string => `${Math.round(value * 100)}%`

export interface RcaFeedbackState {
  reportId: string
  projectId: string
  testId: string
  verdict: 'helpful' | 'unhelpful' | null
  correction: string | null
}

export const RcaPanel = ({
  report,
  feedback,
  occurrence,
  knownIssue = null,
}: {
  report: NonNullable<RcaGetResult>
  feedback?: RcaFeedbackState | null
  occurrence?: RcaOccurrenceContext | null
  knownIssue?: KnownIssueSource | null
}) => (
  <div className="card rca">
    <div className="row-between" style={{ marginBottom: '0.75rem' }}>
      <strong>Root cause analysis</strong>
      <span className="muted" style={{ fontSize: '0.8rem' }}>
        {report.llmModel} · {report.tokenCost.toLocaleString()} tokens
      </span>
    </div>

    {occurrence ? <RcaOccurrenceNote {...occurrence} /> : null}

    <p style={{ marginBottom: '0.75rem' }}>{report.summary}</p>

    <div className="rca-grid">
      <div>
        <div className="rca-label">Likely cause</div>
        <div>{report.likelyCause}</div>
      </div>
      <div>
        <div className="rca-label">Suggested action</div>
        <div>{report.suggestedAction}</div>
      </div>
      <div>
        <div className="rca-label">Confidence</div>
        <div>
          {percent(report.confidence)}
          {report.similarPast.length > 0 ? (
            <span className="muted" style={{ fontSize: '0.78rem' }}>
              {' '}
              · grounded in {report.similarPast.length} past{' '}
              {report.similarPast.length === 1 ? 'analysis' : 'analyses'}
            </span>
          ) : null}
        </div>
      </div>
    </div>

    {report.similarPast.length > 0 ? (
      <div style={{ marginTop: '0.9rem' }}>
        <div className="rca-label">
          {knownIssue ? 'Copied from' : 'Seen before — shown to the model'}
        </div>
        <ul className="reasons">
          {report.similarPast.map((similar) => (
            <li key={similar.signatureId}>
              <span className="muted">{similar.summary}</span>
              {similar.resolution ? <span> → {similar.resolution}</span> : null}
            </li>
          ))}
        </ul>
      </div>
    ) : null}

    {feedback ? (
      <form action={submitRcaFeedback} style={{ marginTop: '0.9rem' }}>
        <input type="hidden" name="projectId" value={feedback.projectId} />
        <input type="hidden" name="testId" value={feedback.testId} />
        <input type="hidden" name="reportId" value={feedback.reportId} />
        <div className="rca-label" style={{ marginBottom: '0.4rem' }}>
          {feedback.verdict ? 'Your verdict' : 'Was this useful?'}
        </div>
        <textarea
          className="input"
          name="correction"
          rows={2}
          placeholder="What was the real cause? (optional — this is what builds the eval set)"
          defaultValue={feedback.correction ?? ''}
          style={{ width: '100%', marginBottom: '0.4rem' }}
        />
        <div style={{ display: 'flex', gap: '0.4rem' }}>
          <button
            className="btn"
            type="submit"
            name="verdict"
            value="helpful"
            aria-pressed={feedback.verdict === 'helpful'}
          >
            Helpful
          </button>
          <button
            className="btn"
            type="submit"
            name="verdict"
            value="unhelpful"
            aria-pressed={feedback.verdict === 'unhelpful'}
          >
            Not helpful
          </button>
        </div>
      </form>
    ) : null}

    <RcaSource knownIssue={knownIssue} />
  </div>
)
