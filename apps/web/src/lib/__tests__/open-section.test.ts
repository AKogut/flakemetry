import { describe, expect, it } from 'vitest'

import { openSection } from '../open-section'

const PROJECT = '/projects/11111111-1111-4111-8111-111111111111'
const SECTIONS = ['runs', 'flaky', 'suite-health', 'health', 'cost', 'settings/teams']

const marked = (pathname: string) =>
  SECTIONS.flatMap((section) => {
    const open = openSection(pathname, PROJECT, section)
    return open ? [[section, open]] : []
  })

describe('openSection', () => {
  it('marks a page on its own link', () => {
    for (const section of SECTIONS) {
      expect(marked(`${PROJECT}/${section}`)).toEqual([[section, 'page']])
    }
  })

  it('marks the runs on the page of a run', () => {
    expect(marked(`${PROJECT}/runs/one`)).toEqual([['runs', 'true']])
  })

  it('marks the flaky board on the page of a test and of a trace', () => {
    expect(marked(`${PROJECT}/tests/one`)).toEqual([['flaky', 'true']])
    expect(marked(`${PROJECT}/tests/one/executions/two`)).toEqual([['flaky', 'true']])
  })

  it('marks nothing on a page that no link leads to', () => {
    expect(marked(`${PROJECT}/runs-of-another-kind`)).toEqual([])
    expect(marked(`${PROJECT}/settings/teams-of-another-kind`)).toEqual([])
    expect(marked(PROJECT)).toEqual([])
  })
})
