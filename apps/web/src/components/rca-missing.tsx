import type { MissingAnalysis } from '@flakemetry/queries'

const reasonOf = (missing: MissingAnalysis): string => {
  if (missing.reason === 'oversized') {
    return `The request for this failure needs about ${missing.tokens.toLocaleString()} tokens, more than the daily token budget of the project allows, so it was not sent. With a larger budget it is sent the next time the failure comes back.`
  }
  const refusal = `The model provider refused the request for this failure. The error may be too long for ${missing.model}, or a setting of the provider may be wrong.`
  return missing.isFinal
    ? `${refusal} The request is not sent again until another model is set.`
    : `${refusal} The request is sent again when the failure comes back after a day or more.`
}

export const RcaMissing = ({ missing }: { missing: MissingAnalysis }) => (
  <div className="card rca">
    <div style={{ marginBottom: '0.75rem' }}>
      <strong>No root cause analysis</strong>
    </div>
    <p className="muted" style={{ marginBottom: 0 }}>
      {reasonOf(missing)}
    </p>
  </div>
)
