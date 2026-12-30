'use client'

import type { IngestSpan } from '@flakemetry/contracts'
import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'

import {
  axisTicks,
  barIn,
  buildWaterfall,
  deepestError,
  formatTick,
  shownRows,
  type TimeWindow,
  type WaterfallRow,
  windowOf,
} from '@/lib/waterfall'

const KINDS = ['step', 'http', 'browser', 'other'] as const

const kindOf = ({ kind }: IngestSpan): string =>
  (KINDS as readonly string[]).includes(kind) ? kind : 'other'

const attributeEntries = (attributes: IngestSpan['attributes']): [string, string][] =>
  attributes ? Object.entries(attributes).map(([key, value]) => [key, String(value)]) : []

const keepInAddress = (spanId: string | null): void => {
  const address = new URL(window.location.href)
  if (spanId) address.searchParams.set('span', spanId)
  else address.searchParams.delete('span')
  window.history.replaceState(null, '', address)
}

const SpanDrawer = ({
  row: { span, offsetMs },
  zoomed,
  onZoom,
  onClose,
}: {
  row: WaterfallRow
  zoomed: boolean
  onZoom: () => void
  onClose: () => void
}) => {
  const attributes = attributeEntries(span.attributes)
  return (
    <aside className="wf-drawer card">
      <div className="row-between wf-drawer-head">
        <strong className="mono">{span.name}</strong>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onClose}
          aria-label="Close span details"
        >
          ✕
        </button>
      </div>

      <div className="wf-meta">
        <span className="wf-kind" data-kind={kindOf(span)}>
          {span.kind}
        </span>
        <span>{span.durationMs}ms</span>
        <span className="muted">starts at {formatTick(offsetMs)}</span>
        <span className={span.status === 'error' ? 'wf-error-word' : 'muted'}>{span.status}</span>
      </div>

      {span.error ? (
        <div className="error-box mono">
          {span.error.type ? `${span.error.type}: ` : ''}
          {span.error.message}
          {span.error.stack ? `\n\n${span.error.stack}` : ''}
        </div>
      ) : null}

      {zoomed ? null : (
        <button type="button" className="btn btn-secondary" onClick={onZoom}>
          Zoom to this span
        </button>
      )}

      {attributes.length > 0 ? (
        <table>
          <tbody>
            {attributes.map(([key, value]) => (
              <tr key={key}>
                <td className="mono muted">{key}</td>
                <td className="mono">{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">No attributes recorded.</p>
      )}
    </aside>
  )
}

export const TraceWaterfall = ({
  spans,
  rootSpanId,
  openSpan = null,
}: {
  spans: IngestSpan[]
  rootSpanId: string | null
  openSpan?: string | null
}) => {
  const { rows, totalMs } = useMemo(() => buildWaterfall(spans, rootSpanId), [spans, rootSpanId])
  const [selected, setSelected] = useState<string | null>(openSpan)
  const [focused, setFocused] = useState<string | null>(openSpan)
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [zoom, setZoom] = useState<TimeWindow | null>(null)
  const list = useRef<HTMLDivElement>(null)

  const focusRow = (spanId: string): void => {
    setFocused(spanId)
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`[data-span="${CSS.escape(spanId)}"]`)?.focus(),
    )
  }

  useEffect(() => {
    if (!openSpan) return
    list.current
      ?.querySelector(`[data-span="${CSS.escape(openSpan)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [openSpan])

  if (rows.length === 0) {
    return <div className="empty">No spans were recorded for this execution.</div>
  }

  const byId = new Map(rows.map((row) => [row.span.spanId, row]))
  const shown = shownRows(rows, { folded, errorsOnly, zoom })
  const timeWindow = zoom ?? { fromMs: 0, toMs: totalMs }
  const ticks = axisTicks(timeWindow)
  const errors = rows.filter(({ span }) => span.status === 'error')
  const parents = rows.filter(({ inside }) => inside.length > 0).map(({ span }) => span.spanId)
  const kinds = KINDS.filter((kind) => rows.some(({ span }) => kindOf(span) === kind))
  const selectedRow = selected ? byId.get(selected) : undefined
  const reachable = shown.find(({ span }) => span.spanId === focused) ?? shown[0]

  const select = (spanId: string | null): void => {
    setSelected(spanId)
    keepInAddress(spanId)
  }

  const setFold = (spanId: string, fold: boolean): void => {
    const next = new Set(folded)
    if (fold) next.add(spanId)
    else next.delete(spanId)
    setFolded(next)
  }

  const goToError = (): void => {
    const error = deepestError(rows)
    if (!error) return
    setFolded(new Set([...folded].filter((spanId) => !error.parents.includes(spanId))))
    setZoom(null)
    select(error.span.spanId)
    focusRow(error.span.spanId)
  }

  const move = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape' && selected) {
      select(null)
      return
    }
    if (!reachable || !(event.target as HTMLElement).matches('.wf-row')) return
    const place = shown.indexOf(reachable)
    const { spanId } = reachable.span
    const open = reachable.inside.length > 0 && !folded.has(spanId)
    const to = (row: WaterfallRow | undefined): void => {
      if (row) focusRow(row.span.spanId)
    }
    const actions: Record<string, () => void> = {
      ArrowDown: () => to(shown[place + 1]),
      ArrowUp: () => to(shown[place - 1]),
      Home: () => to(shown[0]),
      End: () => to(shown[shown.length - 1]),
      ArrowRight: () => {
        if (folded.has(spanId)) setFold(spanId, false)
        else if (open) to(shown[place + 1])
      },
      ArrowLeft: () => {
        if (open) setFold(spanId, true)
        else to(shown.find(({ span }) => span.spanId === reachable.parents.at(-1)))
      },
    }
    const action = actions[event.key]
    if (!action) return
    event.preventDefault()
    action()
  }

  return (
    <div className="wf-layout">
      <div>
        <div className="wf-tools" data-live="">
          {errors.length > 0 ? (
            <>
              <button type="button" className="filter-tab" onClick={goToError}>
                Go to the error
              </button>
              <button
                type="button"
                className="filter-tab"
                aria-pressed={errorsOnly}
                data-active={errorsOnly}
                onClick={() => setErrorsOnly(!errorsOnly)}
              >
                Only errors <span className="filter-count">{errors.length}</span>
              </button>
            </>
          ) : null}
          {parents.length > 0 ? (
            <button
              type="button"
              className="filter-tab"
              onClick={() => setFolded(folded.size > 0 ? new Set() : new Set(parents))}
            >
              {folded.size > 0 ? 'Unfold all' : 'Fold all'}
            </button>
          ) : null}
          {zoom ? (
            <button type="button" className="filter-tab" onClick={() => setZoom(null)}>
              Show the whole trace
            </button>
          ) : null}
        </div>

        <div className="wf-line wf-axis" aria-hidden="true">
          <span />
          <span className="wf-track">
            {ticks.map(({ ms, pct }) => (
              <span key={ms} className="wf-tick" style={{ left: `${pct}%` }}>
                {formatTick(ms)}
              </span>
            ))}
          </span>
          <span />
        </div>

        <div
          ref={list}
          className="waterfall"
          role="group"
          aria-label="Spans"
          onKeyDown={move}
          style={{ '--ticks': ticks.length } as CSSProperties}
        >
          {shown.map((row) => {
            const { span, depth, inside } = row
            const bar = barIn(row, timeWindow)
            const active = span.spanId === selected
            const isFolded = folded.has(span.spanId)
            const failed = span.status === 'error'
            const hidden = isFolded
              ? inside.filter((spanId) => byId.get(spanId)?.span.status === 'error').length
              : 0
            return (
              <div
                key={span.spanId}
                className="wf-item"
                style={{ '--depth': depth } as CSSProperties}
              >
                {inside.length > 0 ? (
                  <button
                    type="button"
                    className="wf-fold"
                    data-live=""
                    tabIndex={-1}
                    aria-expanded={!isFolded}
                    aria-label={`Spans inside ${span.name}`}
                    onClick={() => setFold(span.spanId, !isFolded)}
                  />
                ) : null}
                <button
                  type="button"
                  className={`wf-line wf-row${active ? ' wf-row-active' : ''}`}
                  data-span={span.spanId}
                  tabIndex={row === reachable ? 0 : -1}
                  aria-current={active ? 'true' : undefined}
                  onFocus={() => setFocused(span.spanId)}
                  onClick={() => select(active ? null : span.spanId)}
                >
                  <span className="wf-name mono" title={span.name}>
                    {span.name}
                    {failed ? <span className="wf-error"> error</span> : null}
                    {isFolded ? (
                      <span className="muted">
                        {` +${inside.length}`}
                        {hidden > 0 ? `, ${hidden} with an error` : ''}
                      </span>
                    ) : null}
                  </span>
                  <span className="wf-track">
                    {ticks.map(({ ms, pct }) => (
                      <span key={ms} className="wf-grid" style={{ left: `${pct}%` }} />
                    ))}
                    <span
                      className="wf-bar"
                      data-kind={kindOf(span)}
                      data-error={failed}
                      style={{ left: `${bar.offsetPct}%`, width: `${bar.widthPct}%` }}
                    />
                  </span>
                  <span className="wf-dur muted">{span.durationMs}ms</span>
                </button>
              </div>
            )
          })}
        </div>

        <div className="wf-foot">
          {kinds.length > 1 ? (
            <span className="wf-kinds">
              {kinds.map((kind) => (
                <span key={kind} className="wf-kind" data-kind={kind}>
                  {kind}
                </span>
              ))}
            </span>
          ) : null}
          <span className="muted wf-keys" data-live="">
            <kbd>↑</kbd> <kbd>↓</kbd> move <kbd>←</kbd> <kbd>→</kbd> fold and unfold
          </span>
        </div>
      </div>

      {selectedRow ? (
        <SpanDrawer
          row={selectedRow}
          zoomed={zoom?.fromMs === selectedRow.offsetMs && zoom.toMs === windowOf(selectedRow).toMs}
          onZoom={() => setZoom(windowOf(selectedRow))}
          onClose={() => {
            select(null)
            focusRow(selectedRow.span.spanId)
          }}
        />
      ) : (
        <aside className="wf-drawer card">
          <p className="muted" style={{ margin: 0 }}>
            Select a span to see its attributes, timing, and any exception.
          </p>
        </aside>
      )}
    </div>
  )
}
