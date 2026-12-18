'use client'

export const SomethingWentWrong = ({ error, retry }: { error: unknown; retry: () => void }) => {
  const digest = error instanceof Error && 'digest' in error ? String(error.digest) : null

  return (
    <>
      <h1 className="page-title">Something went wrong</h1>
      <p className="page-subtitle">
        The page could not be shown, or the change could not be saved. Check what was saved before
        you send it again.
      </p>
      {digest ? (
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          Reference <span className="mono">{digest}</span>. The log of the dashboard has the reason
          under this number.
        </p>
      ) : null}
      <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
        <button className="btn" type="button" onClick={retry}>
          Try again
        </button>
        <a className="btn btn-secondary" href="/">
          Go to your projects
        </a>
      </div>
    </>
  )
}
