import { getPrismaClient } from '@flakemetry/db'
import {
  countTestsWithoutSignal,
  flakyBoard,
  getEffectiveProjectPolicy,
  RECENT_TRIES,
  recentOutcomes,
} from '@flakemetry/queries'

import { AppLink } from '@/components/app-link'
import { FilterTabs } from '@/components/filter-tabs'
import { OutcomeStrip } from '@/components/outcome-strip'
import { ParamsChip } from '@/components/params-chip'
import { ScoreBadge, TrendArrow } from '@/components/score'
import { SearchField } from '@/components/search-field'
import { findOnBoard, nextSort, parseSort, sortBoard, type SortKey, SORTS } from '@/lib/flaky-sort'
import { formatPercent, formatWhen, testLocation } from '@/lib/format'
import { paramLabels } from '@/lib/param-labels'
import { requireProjectViewer } from '@/lib/viewer'

const prisma = getPrismaClient()

const BOARD_LIMIT = 100

const FILTERS = [
  { key: 'candidates', label: 'Quarantine candidates' },
  { key: 'rising', label: 'Getting worse' },
] as const

const SORT_KEYS = Object.keys(SORTS) as SortKey[]

export default async function FlakyBoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { projectId } = await params
  const query = await searchParams
  const textOf = (name: string): string | undefined => {
    const value = query[name]
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined
  }
  const filter = FILTERS.find(({ key }) => key === textOf('filter'))?.key
  const owner = textOf('owner')
  const text = textOf('q')
  const sort = parseSort(query.sort)
  const sortText = textOf('sort')
  await requireProjectViewer(projectId)

  const [board, policy, withoutSignal] = await Promise.all([
    flakyBoard(prisma, projectId, {
      limit: BOARD_LIMIT,
      minScore: 0,
      includeQuarantined: true,
      withSignalOnly: true,
      ...(owner ? { owner } : {}),
    }),
    getEffectiveProjectPolicy(prisma, projectId),
    countTestsWithoutSignal(prisma, projectId),
  ])

  const filtered = board.items.filter((item) => {
    if (filter === 'candidates') return item.quarantineCandidate
    if (filter === 'rising') return item.trend === 'rising'
    return true
  })

  const items = sortBoard(text ? findOnBoard(filtered, text) : filtered, sort)

  const listed = items.map((item) => item.testIdentityId)
  const [labels, outcomes] = await Promise.all([
    paramLabels(projectId, listed),
    recentOutcomes(prisma, projectId, listed),
  ])

  const showOwner = items.some((item) => item.owners.length > 0)
  const showStatus = items.some((item) => item.quarantined || item.quarantineCandidate)

  const bar = policy.effective.flakyThreshold.value
  const highestScore = board.items[0]?.score ?? 0
  const emptyFilterMessage =
    filter === 'rising'
      ? 'No test is failing noticeably more often than it used to.'
      : highestScore >= bar
        ? `No test with enough runs has reached the quarantine bar, a flaky score of ${bar.toFixed(2)}.`
        : `No test has reached the quarantine bar, a flaky score of ${bar.toFixed(2)}. The highest score here is ${highestScore.toFixed(2)}.`

  const emptyBoardMessage = owner
    ? 'No ranked test has this owner.'
    : withoutSignal > 0
      ? 'No test here has a retry or a failure outside a run where most of the suite failed, so there is nothing to rank.'
      : 'No scored tests yet — ingest a few runs to build history.'

  const base = `/projects/${projectId}/flaky`
  const hrefWith = (patch: Record<string, string | undefined>): string => {
    const wanted = Object.entries({ filter, owner, q: text, sort: sortText, ...patch }).filter(
      (entry): entry is [string, string] => Boolean(entry[1]),
    )
    const next = new URLSearchParams(wanted).toString()
    return next ? `${base}?${next}` : base
  }
  const sorted = (key: SortKey) => {
    const active = sort.key === key
    return (
      <th aria-sort={active ? (sort.ascending ? 'ascending' : 'descending') : undefined}>
        <AppLink href={hrefWith({ sort: nextSort(key, sort) })} scroll={false}>
          {SORTS[key].label}
          {active ? <span aria-hidden="true">{sort.ascending ? '↑' : '↓'}</span> : null}
        </AppLink>
      </th>
    )
  }

  return (
    <>
      <h1 className="page-title">Flaky board</h1>
      <p className="page-subtitle">
        Tests ranked by how much they are eroding trust, with the signals behind each score.
      </p>

      <div className="toolbar">
        <FilterTabs
          label="Tests to show"
          chosen={filter ?? 'all'}
          tabs={[
            { key: 'all', label: 'All', href: hrefWith({ filter: undefined }) },
            ...FILTERS.map(({ key, label }) => ({
              key,
              label,
              href: hrefWith({ filter: key }),
            })),
          ]}
        />
        <SearchField
          label="Find a test, a file or an owner"
          value={text ?? ''}
          keep={Object.fromEntries(
            Object.entries({ filter, owner, sort: sortText }).flatMap(([name, value]) =>
              value ? [[name, value]] : [],
            ),
          )}
        />
        <div className="only-on-a-phone" data-live="">
          <span className="muted sort-label">Sort by</span>
          <FilterTabs
            label="Sort by"
            chosen={sort.key}
            tabs={SORT_KEYS.map((key) => ({
              key,
              label: SORTS[key].label,
              href: hrefWith({ sort: nextSort(key, sort) }),
            }))}
          />
        </div>
      </div>

      {owner ? (
        <p className="muted" style={{ marginTop: '0.6rem' }}>
          Filtered to tests owned by <span className="mono">{owner}</span> ·{' '}
          <AppLink href={hrefWith({ owner: undefined })} className="link">
            clear
          </AppLink>
        </p>
      ) : null}

      <div className="card">
        {items.length === 0 ? (
          <div className="empty">
            {board.items.length === 0
              ? emptyBoardMessage
              : filtered.length === 0
                ? emptyFilterMessage
                : 'No test here matches.'}
          </div>
        ) : (
          <table className="table-stack">
            <thead>
              <tr>
                {sorted('score')}
                {sorted('test')}
                <th>Last {RECENT_TRIES} tries</th>
                {showOwner ? <th>Owner</th> : null}
                {sorted('flips')}
                {sorted('rerun')}
                {sorted('last')}
                {showStatus ? <th>Status</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.testIdentityId}>
                  <td>
                    <span style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center' }}>
                      <ScoreBadge score={item.score} threshold={bar} />
                      <TrendArrow trend={item.trend} />
                    </span>
                  </td>
                  <td className="name stack-main">
                    <AppLink href={`/projects/${projectId}/tests/${item.testIdentityId}`}>
                      <div style={{ fontWeight: 600 }}>
                        {item.title}
                        <ParamsChip label={labels.get(item.testIdentityId)} />
                      </div>
                      <div className="muted mono" style={{ fontSize: '0.8rem' }}>
                        {testLocation(item.suite, item.filePath)}
                      </div>
                    </AppLink>
                  </td>
                  <td className="stack-main">
                    <OutcomeStrip
                      outcomes={outcomes.get(item.testIdentityId) ?? []}
                      slots={RECENT_TRIES}
                    />
                  </td>
                  {showOwner ? (
                    <td className="muted name stack-optional" data-label="Owner">
                      {item.owners.length === 0 ? (
                        <span className="muted">—</span>
                      ) : (
                        item.owners.map((ownerHandle) => (
                          <AppLink
                            key={ownerHandle}
                            href={hrefWith({ owner: ownerHandle })}
                            className="mono"
                            style={{ marginRight: '0.4rem' }}
                          >
                            {ownerHandle}
                          </AppLink>
                        ))
                      )}
                    </td>
                  ) : null}
                  <td className="muted" data-label="Flip rate">
                    {formatPercent(item.flipRate)}
                  </td>
                  <td className="muted" data-label="Pass on rerun">
                    {formatPercent(item.passOnRerunRate)}
                  </td>
                  <td className="muted nowrap" data-label="Last flaked (UTC)">
                    {item.lastFlakedAt ? formatWhen(item.lastFlakedAt) : '—'}
                  </td>
                  {showStatus ? (
                    <td className="stack-optional" data-label="Status">
                      {item.quarantined ? (
                        <span className="pill pill-quarantined">quarantined</span>
                      ) : item.quarantineCandidate ? (
                        <span className="pill pill-candidate">candidate</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {board.items.length === BOARD_LIMIT ? (
        <p className="muted" style={{ fontSize: '0.8rem', marginTop: '0.8rem' }}>
          Showing the top {BOARD_LIMIT} scored tests. The filters, the search and the order apply to
          these.
        </p>
      ) : null}

      {board.items.length > 0 && withoutSignal > 0 ? (
        <p className="muted" style={{ fontSize: '0.8rem', marginTop: '0.8rem' }}>
          {withoutSignal.toLocaleString()} {withoutSignal === 1 ? 'test is' : 'tests are'} not
          ranked: no retry and no failure outside a run where most of the suite failed.
        </p>
      ) : null}
    </>
  )
}
