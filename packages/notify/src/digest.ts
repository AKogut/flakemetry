import type { NotificationEvent } from './message'

export const MAX_SEPARATE_MESSAGES = 10

const SHOWN = 5

const HEADINGS: Record<NotificationEvent['type'], string> = {
  flaky_detected: 'new flaky tests detected',
  quarantine_changed: 'quarantine changes',
  rca_ready: 'root-cause analyses ready',
  suite_regressed: 'suite health regressions',
  suite_slowed: 'suite duration regressions',
  ai_budget_spent: 'AI budget alerts',
  channel_test: 'test messages',
}

export const digestOf = (
  events: readonly [NotificationEvent, ...NotificationEvent[]],
  projectUrl: string | null,
): NotificationEvent => {
  const [{ type, projectId, url, dedupeKey }] = events
  const count = events.length
  const shown = [...new Set(events.slice(0, SHOWN).map(({ summary }) => summary))]
  const isOnePage = events.every((event) => event.url === url)
  return {
    type,
    projectId,
    heading: `${count} ${HEADINGS[type]}`,
    summary: [...shown, `and ${count - shown.length} more`].join('\n'),
    url: isOnePage ? url : projectUrl,
    dedupeKey: `${dedupeKey}+${count - 1}`,
    count,
  }
}
