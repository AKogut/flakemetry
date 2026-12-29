import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'

import { accepted, problemsOf, readExamples, withRelease } from '../release-examples.mjs'

const release = (name, digit) => ({ name, commit: String(digit).repeat(40) })
const OLDEST = release('v2031.01.05', 1)
const LAST_BUT_ONE = release('v2031.01.06', 2)
const LAST = release('v2031.01.06.2', 3)

const examples = readExamples(resolve(import.meta.dirname, '../..'))

const history = [OLDEST, LAST_BUT_ONE, LAST].map(({ commit }) => commit)
const repository = ({ head, bumped = false }) => ({
  head: () => head,
  tags: () => [LAST_BUT_ONE, { name: 'v1', commit: LAST.commit }, LAST, OLDEST],
  isAncestor: (ancestor, commit) => {
    const order = [...history, 'head']
    return order.indexOf(ancestor) <= order.indexOf(commit)
  },
  versionsAt: (commit) => new Map([['sdk', bumped && commit === 'head' ? '1.1.0' : '1.0.0']]),
})
const day = new Date('2031-01-07T09:00:00Z')

describe('the releases the examples may name', () => {
  it('are the last two, so a new release turns nothing red', () => {
    assert.deepEqual(accepted(repository({ head: 'head' }), day), [LAST, LAST_BUT_ONE])
    assert.deepEqual(accepted(repository({ head: LAST.commit }), day), [LAST, LAST_BUT_ONE])
  })

  it('are only the last one in a change that makes the next release', () => {
    assert.deepEqual(accepted(repository({ head: 'head', bumped: true }), day), [LAST])
  })
})

describe('the examples', () => {
  it('are all found, and all get the name and the commit of a release', () => {
    assert.deepEqual(problemsOf(withRelease(examples, LAST), [LAST]), [])
  })

  it('are refused in every file when their release is too old', () => {
    const problems = problemsOf(withRelease(examples, OLDEST), [LAST, LAST_BUT_ONE])

    for (const { file } of examples) {
      assert.ok(problems.includes(`${file} names ${OLDEST.name}.`), file)
    }
  })

  it('pin the action to the commit of the release they name', () => {
    const elsewhere = withRelease(examples, { ...LAST, commit: OLDEST.commit })

    assert.deepEqual(problemsOf(elsewhere, [LAST, LAST_BUT_ONE]), [
      `apps/docs/guide/github-action.md names ${OLDEST.commit}.`,
    ])
  })

  it('are missed when a page no longer has one', () => {
    const [first, ...others] = withRelease(examples, LAST)
    const emptied = [{ ...first, text: '' }, ...others]

    assert.match(problemsOf(emptied, [LAST]).join(), new RegExp(`^${first.file} has lost`))
  })

  it('leave the release that a page tells about as it is', () => {
    const guide = withRelease(examples, LAST).find(({ file }) => file.endsWith('self-hosting.md'))

    assert.match(guide.text, /starting with `v2026\.12\.15`/)
  })
})
