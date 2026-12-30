'use client'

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
  href?: string
}

const Readout = ({ value, detail }: Pick<Column, 'value' | 'detail'>) => (
  <span className="readout" aria-hidden="true">
    <strong>{value}</strong>
    <span>{detail}</span>
  </span>
)

export const Columns = ({
  label,
  columns,
  slots,
  summary,
}: {
  label: string
  columns: Column[]
  slots: number
  summary: ReactNode
}) => {
  const [open, setOpen] = useState(columns.length - 1)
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
    <div className="columns" role="group" aria-label={label} onKeyDown={move}>
      <div className="readout">{summary}</div>
      <div
        className="columns-track"
        data-marks={columns.some(({ marked }) => marked !== undefined)}
        style={{ '--slots': Math.max(slots, columns.length) } as CSSProperties}
      >
        {columns.map(({ key, value, detail, height, tone, marked, href }, index) => {
          const shared = {
            className: 'column',
            tabIndex: index === reachable ? 0 : -1,
            'aria-label': `${value}, ${detail}`,
            onFocus: () => setOpen(index),
            style: index === 0 && empty > 0 ? { gridColumnStart: empty + 1 } : undefined,
          }
          const body = (
            <>
              {height === null ? null : (
                <span
                  className="column-bar"
                  data-zero={height === 0}
                  style={{ height: `${height * 100}%`, '--tone': tone } as CSSProperties}
                />
              )}
              {marked ? <span className="column-mark" /> : null}
              <Readout value={value} detail={detail} />
            </>
          )
          return href ? (
            <AppLink key={key} href={href} {...shared}>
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
