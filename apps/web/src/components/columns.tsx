'use client'

import type { TestStatus } from '@flakemetry/contracts'
import { type CSSProperties, type KeyboardEvent, type ReactNode, useState } from 'react'

import { nextPlace } from '@/lib/roving'

import { AppLink } from './app-link'

export interface Column {
  key: string
  value: string
  detail: string
  height: number | null
  tone?: string
  marked?: boolean
  note?: string
  outcome?: TestStatus
  current?: boolean
  href?: string
}

const Readout = ({ value, detail, note }: Pick<Column, 'value' | 'detail' | 'note'>) => (
  <span className="readout" aria-hidden="true">
    <strong>{value}</strong>
    <span>{detail}</span>
    {note ? <span className="readout-note">{note}</span> : null}
  </span>
)

export const Columns = ({
  label,
  columns,
  slots,
  lines = 1,
  summary,
}: {
  label: string
  columns: Column[]
  slots: number
  lines?: number
  summary: ReactNode
}) => {
  const chosen = columns.findIndex(({ current }) => current)
  const [open, setOpen] = useState(chosen >= 0 ? chosen : columns.length - 1)
  const reachable = Math.min(open, columns.length - 1)

  const move = (event: KeyboardEvent<HTMLElement>): void => {
    const place = nextPlace(event.key, reachable, columns.length)
    if (place === null) return
    event.preventDefault()
    setOpen(place)
    event.currentTarget.querySelectorAll<HTMLElement>('.column')[place]?.focus()
  }

  const empty = Math.max(0, slots - columns.length)

  return (
    <div
      className="columns"
      role="group"
      aria-label={label}
      onKeyDown={move}
      style={{ '--readout-lines': lines } as CSSProperties}
    >
      <div className="readout">{summary}</div>
      <div
        className="columns-track"
        data-outcomes={columns.some(({ outcome }) => outcome !== undefined)}
        data-marks={columns.some(({ marked }) => marked !== undefined)}
        style={{ '--slots': Math.max(slots, columns.length) } as CSSProperties}
      >
        {columns.map((column, index) => {
          const { key, value, detail, note, height, tone, marked, outcome, current, href } = column
          const shared = {
            className: 'column',
            tabIndex: index === reachable ? 0 : -1,
            'aria-label': [`${value}, ${detail}`, note].filter(Boolean).join(': '),
            'aria-current': current ? ('true' as const) : undefined,
            onFocus: () => setOpen(index),
            style: index === 0 && empty > 0 ? { gridColumnStart: empty + 1 } : undefined,
          }
          const body = (
            <>
              {outcome ? <span className="column-outcome" data-outcome={outcome} /> : null}
              {height === null ? null : (
                <span
                  className="column-bar"
                  data-zero={height === 0}
                  style={{ height: `${height * 100}%`, '--tone': tone } as CSSProperties}
                />
              )}
              {marked ? <span className="column-mark" /> : null}
              <Readout value={value} detail={detail} note={note} />
            </>
          )
          return href ? (
            <AppLink key={key} href={href} scroll={!href.startsWith('?')} {...shared}>
              {body}
            </AppLink>
          ) : (
            <span key={key} role="img" {...shared}>
              {body}
            </span>
          )
        })}
      </div>
    </div>
  )
}
