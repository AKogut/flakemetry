import type { TestStatus } from '@flakemetry/contracts'
import { RECENT_TRIES } from '@flakemetry/queries'
import { type ReactNode, useId } from 'react'

import { testLocation } from '@/lib/format'

import { AppLink } from './app-link'
import { OutcomeStrip } from './outcome-strip'
import { ParamsChip } from './params-chip'

export interface RankedTest {
  id: string
  href: string
  title: string
  label: string | undefined
  suite: string
  filePath: string
  outcomes: readonly TestStatus[]
  figure: ReactNode
  note?: string
}

export const TestRanking = ({
  title,
  note,
  more,
  empty,
  tests,
}: {
  title: string
  note: string
  more: { href: string; label: string }
  empty: string
  tests: readonly RankedTest[]
}) => {
  const heading = useId()
  return (
    <section className="card" aria-labelledby={heading}>
      <div className="card-head">
        <h2 className="card-title" id={heading}>
          {title}
        </h2>
        <AppLink href={more.href} className="link">
          {more.label}
        </AppLink>
      </div>
      <p className="muted card-note">{tests.length === 0 ? empty : note}</p>
      <ul className="ranking">
        {tests.map((test) => (
          <li key={test.id}>
            <div className="ranking-test">
              <AppLink href={test.href}>{test.title}</AppLink>
              <ParamsChip label={test.label} />
              <div className="mono muted ranking-where">
                {testLocation(test.suite, test.filePath)}
              </div>
            </div>
            <OutcomeStrip outcomes={test.outcomes} slots={RECENT_TRIES} />
            <div className="ranking-figure">
              {test.figure}
              {test.note ? <div className="muted">{test.note}</div> : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
