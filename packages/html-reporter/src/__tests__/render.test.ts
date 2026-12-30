import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { buildReport } from '../build-report'
import { embedJson, renderReport } from '../render'
import { execution, runOf } from './samples'

const HOSTILE = [
  '</script><script>alert(1)</script>',
  '<!--<script>',
  '<img src=x onerror=alert(1)>',
  '"><svg onload=alert(1)>',
  "';alert(1)//",
  '&lt;/script&gt;',
  ']]>',
  '\u2028\u2029',
]

const render = (title: string, message = title): string =>
  renderReport(
    buildReport(
      runOf([
        execution(title, 'fail', {
          suite: title,
          filePath: title,
          params: { [title]: title },
          error: { type: title, message, stack: `${message}\n at ${title}` },
          artifacts: [{ name: title, contentType: title, path: title }],
        }),
      ]),
      { title },
    ),
  )

const dataOf = (html: string): string =>
  /<script type="application\/json" id="data">([^]*?)<\/script>/.exec(html)![1]!

describe('the page of a report', () => {
  it.each(HOSTILE)('keeps %j as text', (value) => {
    const html = render(value)
    expect(html.match(/<script/g)).toHaveLength(2)
    expect(html.match(/<\/script/g)).toHaveLength(2)
    expect(html).not.toMatch(/<(?:img|svg)/)
    expect(html).not.toContain('<!--')

    const data = JSON.parse(dataOf(html))
    expect(data.tests[0].title).toBe(value.replace(/\s+/g, ' ').trim())
  })

  it('writes no sign that could end the script into the data', () => {
    const json = embedJson({ value: HOSTILE.join('') })
    expect(json).not.toMatch(/[<>&\u2028\u2029]/)
    expect(JSON.parse(json)).toEqual({ value: HOSTILE.join('') })
  })

  it('allows its own script and style, and nothing from another host', () => {
    const html = render('pays')
    const policy = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!
    const between = (start: string, end: string): string => html.split(start)[1]!.split(end)[0]!
    const script = between('<script>', '</script>')
    const style = between('<style>', '</style>')
    for (const [directive, source] of [
      ['script-src', script],
      ['style-src', style],
    ]) {
      const hash = createHash('sha256').update(source!).digest('base64')
      expect(policy).toContain(`${directive} 'sha256-${hash}'`)
    }
    expect(policy).toContain("default-src 'none'")
    expect(policy).not.toMatch(/https?:|unsafe/)
    expect(html).not.toMatch(/<(?:link|script src)/)
  })

  it('says the result without JavaScript', () => {
    expect(render('pays')).toContain('pays: 1 failed. This report needs JavaScript')
  })
})
