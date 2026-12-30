import { createHash } from 'node:crypto'

import { script, style } from 'virtual:report-page'

import type { ReportCounts, ReportData } from './data'

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (sign) => ENTITIES[sign]!)

const CLOSES_A_SCRIPT = /[<>&\u2028\u2029]/g

export const embedJson = (value: unknown): string =>
  JSON.stringify(value).replace(
    CLOSES_A_SCRIPT,
    (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )

const hashOf = (source: string): string =>
  `'sha256-${createHash('sha256').update(source).digest('base64')}'`

const contentPolicy = [
  "default-src 'none'",
  `script-src ${hashOf(script)}`,
  `style-src ${hashOf(style)}`,
  "img-src 'self' file: data:",
  "media-src 'self' file:",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const countsText = ({ failed, flaky, passed, skipped }: ReportCounts): string =>
  Object.entries({ failed, flaky, passed, skipped })
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${count} ${label}`)
    .join(', ') || 'no tests'

export const summaryText = ({ counts, run }: ReportData): string =>
  [
    run.missingInputs > 0 ? 'some results are missing, ' : '',
    countsText(counts),
    run.failedOutsideTests ? ', and the run did not pass' : '',
  ].join('')

export const renderReport = (data: ReportData): string =>
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${contentPolicy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<meta name="generator" content="Flakemetry">
<title>${escapeHtml(`${data.title}: ${summaryText(data)}`)}</title>
<style>${style}</style>
</head>
<body>
<div id="app"><p class="noscript">${escapeHtml(`${data.title}: ${summaryText(data)}.`)} This report needs JavaScript to list the tests.</p></div>
<script type="application/json" id="data">${embedJson(data)}</script>
<script>${script}</script>
</body>
</html>
`
