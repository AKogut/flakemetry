import { getPrismaClient } from '@flakemetry/db'
import { canManage, listChannels } from '@flakemetry/queries'

import { ActionForm, FormCheckbox, FormInput, FormSelect } from '@/components/action-form'
import { ChannelState } from '@/components/channel-state'
import { RefreshEvery } from '@/components/refresh-every'
import {
  createNotificationChannel,
  deleteNotificationChannel,
  testNotificationChannel,
} from '@/lib/actions/notifications'
import { shownTarget } from '@/lib/channel-target'
import { NOTIFY_EVENTS } from '@/lib/notify-events'
import { requireUser } from '@/lib/session'
import { requireProjectAccess } from '@/lib/tenant'

const prisma = getPrismaClient()

const LOOK_FOR_A_RESULT_EVERY_MS = 1_500

const EVENT_LABELS: Record<string, string> = {
  flaky_detected: 'Flaky detected',
  quarantine_changed: 'Quarantine changed',
  rca_ready: 'RCA ready',
  suite_regressed: 'Suite regression',
  suite_slowed: 'Suite slowdown',
  ai_budget_spent: 'AI budget spent',
}

export default async function NotificationsPage({
  params,
}: {
  params: Promise<{ projectId: string }>
}) {
  const { projectId } = await params
  const user = await requireUser()
  const project = await requireProjectAccess(user.id, projectId)
  const canEdit = canManage(project.role)

  const channels = await listChannels(prisma, projectId)
  const isTesting = canEdit && channels.some((channel) => channel.test === 'waiting')

  return (
    <>
      <h1 className="page-title">Notifications</h1>
      <p className="page-subtitle">
        Post flaky detections, quarantine changes, RCA reports, and suite regressions to Slack,
        Discord, Microsoft Teams, email, or a signed webhook of your own for this project. Global{' '}
        <span className="mono">FLAKEMETRY_SLACK_WEBHOOK</span> /{' '}
        <span className="mono">FLAKEMETRY_DISCORD_WEBHOOK</span> /{' '}
        <span className="mono">FLAKEMETRY_EMAIL_TO</span> channels still apply on top of these.
        Channels declared in <span className="mono">flakemetry.yml</span> are managed in code and
        cannot be changed here.
      </p>

      {!canEdit ? (
        <div className="notice-box" style={{ borderLeftColor: 'var(--muted)' }}>
          You have read-only access. Only owners and admins can manage notifications, and they see
          here why a channel fails.
        </div>
      ) : null}

      {isTesting ? <RefreshEvery ms={LOOK_FOR_A_RESULT_EVERY_MS} /> : null}

      <div className="card" style={{ marginBottom: '1.5rem' }}>
        {channels.length === 0 ? (
          <div className="empty">No channels yet — add one below.</div>
        ) : (
          <table className="table-stack">
            <thead>
              <tr>
                <th>Kind</th>
                <th>Address</th>
                <th>Events</th>
                <th>Last message (UTC)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {channels.map((channel) => (
                <tr key={channel.id}>
                  <td className="mono">
                    {channel.kind}
                    {canEdit && channel.secret ? (
                      <div
                        className="mono muted"
                        style={{ fontSize: '0.72rem', wordBreak: 'break-all' }}
                      >
                        {channel.secret}
                      </div>
                    ) : null}
                    {channel.source === 'config' ? (
                      <span className="pill pill-candidate" style={{ marginLeft: '0.5rem' }}>
                        flakemetry.yml
                      </span>
                    ) : null}
                  </td>
                  <td className="mono muted" data-label="Address">
                    {shownTarget(channel.target, canEdit)}
                  </td>
                  <td className="muted" data-label="Events">
                    {channel.events.length === 0
                      ? 'all'
                      : channel.events.map((event) => EVENT_LABELS[event] ?? event).join(', ')}
                  </td>
                  <td className="stack-main">
                    <ChannelState channel={channel} canEdit={canEdit} />
                  </td>
                  <td className="stack-main">
                    <div className="channel-actions">
                      {canEdit ? (
                        <ActionForm action={testNotificationChannel}>
                          <input type="hidden" name="projectId" value={projectId} />
                          <input type="hidden" name="channelId" value={channel.id} />
                          <button className="btn btn-secondary" type="submit">
                            Send test
                          </button>
                        </ActionForm>
                      ) : null}
                      {channel.source === 'config' ? (
                        <span className="muted" style={{ fontSize: '0.8rem' }}>
                          managed in config
                        </span>
                      ) : canEdit ? (
                        <form action={deleteNotificationChannel}>
                          <input type="hidden" name="projectId" value={projectId} />
                          <input type="hidden" name="channelId" value={channel.id} />
                          <button className="btn btn-danger" type="submit">
                            Remove
                          </button>
                        </form>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {canEdit ? (
        <div className="card">
          <h2 className="page-title" style={{ fontSize: '1.1rem' }}>
            Add a channel
          </h2>
          <ActionForm action={createNotificationChannel}>
            <input type="hidden" name="projectId" value={projectId} />
            <div className="policy-field">
              <div>
                <label htmlFor="kind">Kind</label>
                <FormSelect id="kind" name="kind" defaultValue="slack">
                  <option value="slack">Slack</option>
                  <option value="discord">Discord</option>
                  <option value="teams">Microsoft Teams</option>
                  <option value="email">Email</option>
                  <option value="webhook">Signed webhook</option>
                </FormSelect>
              </div>
            </div>
            <div className="policy-field">
              <div>
                <label htmlFor="target">Webhook URL or email address</label>
                <FormInput
                  id="target"
                  name="target"
                  type="text"
                  placeholder="https://hooks.slack.com/services/…  or  alerts@acme.com"
                  required
                />
                <p className="policy-help">
                  Slack, Discord and Teams take an https webhook URL. For Teams, create it with
                  Workflows in the channel. Email takes a recipient address (requires{' '}
                  <span className="mono">FLAKEMETRY_SMTP_*</span> on the worker).
                </p>
              </div>
            </div>
            <div className="policy-field">
              <div role="group" aria-labelledby="events">
                <div id="events" className="muted" style={{ fontSize: '0.85rem' }}>
                  Events (leave all unchecked for every event)
                </div>
                <div
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.5rem' }}
                >
                  {NOTIFY_EVENTS.map((event) => (
                    <label key={event} style={{ display: 'inline-flex', gap: '0.35rem' }}>
                      <FormCheckbox name={`event:${event}`} />
                      {EVENT_LABELS[event] ?? event}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <button className="btn" type="submit" style={{ marginTop: '1rem' }}>
              Add channel
            </button>
          </ActionForm>
        </div>
      ) : null}
    </>
  )
}
