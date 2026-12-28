import { errorHead, wholeError } from '@/lib/run-tests'

export const ErrorText = ({ message }: { message: string | null }) => {
  const head = errorHead(message)
  if (!head) return null
  const whole = wholeError(message)
  if (whole === head) return <div className="error-box mono run-error">{head}</div>
  return (
    <details className="error-box mono run-error">
      <summary>
        <span className="when-closed">{head}</span>
        <span className="when-open">Show only the start</span>
      </summary>
      {whole}
    </details>
  )
}
