import type { TraceDuration } from '@/lib/trace-duration'

export const TraceDurations = ({ testMs, traceMs }: TraceDuration) =>
  traceMs === null ? (
    <div className="muted">{`${testMs}ms`}</div>
  ) : (
    <>
      <div className="muted">{`Test took ${testMs}ms`}</div>
      <div className="muted">{`Trace covers ${traceMs}ms`}</div>
    </>
  )

export const SharedSetupNote = ({ testMs, traceMs }: TraceDuration) =>
  traceMs !== null && traceMs > testMs ? (
    <p className="muted" style={{ fontSize: '0.8rem', margin: '0 0 0.6rem' }}>
      The trace also covers setup shared with other tests, such as starting a browser, which the
      test&apos;s time leaves out.
    </p>
  ) : null
