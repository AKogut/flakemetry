import type { ChannelWithState } from '@flakemetry/queries'

import { formatWhenExactly } from '@/lib/format'

const lostTest = ({ test, testRequestedAt }: ChannelWithState): string | null => {
  if (!testRequestedAt) return null
  const at = formatWhenExactly(testRequestedAt)
  if (test === 'not picked up') {
    return `No worker took the test of ${at}. Check that the worker runs and is as new as the dashboard.`
  }
  if (test === 'no result') {
    return `The worker took the test of ${at} and did not say how it went. Send another one.`
  }
  return null
}

const LastMessage = ({ channel, canEdit }: { channel: ChannelWithState; canEdit: boolean }) => {
  const { lastAttemptAt, lastDeliveredAt, lastFailure } = channel
  if (!lastAttemptAt) return <span className="muted">Nothing sent yet</span>
  if (lastFailure === null) {
    return (
      <>
        <span className="status">
          <span className="dot dot-passed" />
          Delivered
        </span>{' '}
        <span className="muted nowrap">{formatWhenExactly(lastAttemptAt)}</span>
      </>
    )
  }
  return (
    <>
      <span className="status">
        <span className="dot dot-failed" />
        Failed
      </span>{' '}
      <span className="muted nowrap">{formatWhenExactly(lastAttemptAt)}</span>
      {canEdit ? <div>{lastFailure}</div> : null}
      <div className="muted">
        {lastDeliveredAt
          ? `Last delivered ${formatWhenExactly(lastDeliveredAt)}`
          : 'Never delivered'}
      </div>
    </>
  )
}

export const ChannelState = ({
  channel,
  canEdit,
}: {
  channel: ChannelWithState
  canEdit: boolean
}) => {
  const lost = canEdit ? lostTest(channel) : null
  return (
    <div className="channel-state" aria-live="polite">
      {canEdit && channel.test === 'waiting' ? (
        <span className="status">
          <span className="dot dot-running" />
          Sending a test…
        </span>
      ) : (
        <LastMessage channel={channel} canEdit={canEdit} />
      )}
      {lost ? <div className="form-error">{lost}</div> : null}
    </div>
  )
}
