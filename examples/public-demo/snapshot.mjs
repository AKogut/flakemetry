import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setImmediate as releaseParsedPages } from 'node:timers/promises'

import { getPrismaClient } from '@flakemetry/db'

import { analysedFailuresOf } from './lib/analyses.mjs'
import { browserTestsOf, renderOverview } from './lib/overview.mjs'
import {
  pageFileFor,
  parsePage,
  pointsAtApp,
  refusedElements,
  relativeLink,
  selectedExecutionOf,
  unlink,
  withoutLiveControls,
  writePage,
} from './lib/site.mjs'

const [provisionedFile, output] = process.argv.slice(2)
if (!provisionedFile || !output) {
  process.stderr.write('usage: snapshot.mjs <provisioned.json> <output directory>\n')
  process.exit(1)
}

const web = (process.env.DEMO_WEB_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
const api = (process.env.FLAKEMETRY_ENDPOINT ?? 'http://localhost:4000').replace(/\/+$/, '')
const prisma = getPrismaClient()
const projects = JSON.parse(readFileSync(provisionedFile, 'utf8'))
const analysed = await analysedFailuresOf(prisma, projects)

const STYLESHEET = 'assets/style.css'
const ICON = 'assets/icon.svg'
const MAX_TRACES_PER_TEST = 2
const RUN_PAGES_PER_PROJECT = 30
const CONCURRENCY = 8

rmSync(output, { recursive: true, force: true })
mkdirSync(join(output, 'assets'), { recursive: true })
copyFileSync(new URL('../../apps/web/src/app/icon.svg', import.meta.url), join(output, ICON))

const stylesheets = new Map()
const collectStylesheets = async (document) => {
  for (const element of document.querySelectorAll('link[rel="stylesheet"]')) {
    const href = element.getAttribute('href')
    if (href && !stylesheets.has(href)) {
      const response = await fetch(`${web}${href}`)
      if (!response.ok) throw new Error(`stylesheet ${href}: ${response.status}`)
      stylesheets.set(href, await response.text())
    }
  }
}

const snapshotProject = async (project) => {
  const base = `/projects/${project.projectId}`
  const identities = await prisma.testIdentity.findMany({
    where: { projectId: project.projectId },
    select: { id: true, fingerprint: true },
  })
  const fingerprintById = new Map(
    identities.map((row) => [row.id, row.fingerprint.replace('sha256:', '').slice(0, 16)]),
  )

  const recentRuns = await prisma.run.findMany({
    where: { projectId: project.projectId },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    take: RUN_PAGES_PER_PROJECT,
    select: { id: true },
  })
  const runPages = new Set(recentRuns.map((run) => run.id))
  const isRunPage = (file) => file.startsWith(`${project.slug}/runs/`)
  const isRunList = (file) =>
    file === `${project.slug}/runs.html` || file.startsWith(`${project.slug}/runs-`)
  const isRunLink = (url) => /^\/runs\/[0-9a-f-]{36}$/.test(url.pathname.slice(base.length))

  const queued = new Map()
  const deferred = new Map()
  const fileOf = (url) => pageFileFor(url, base, project.slug, fingerprintById, { runPages })
  const enqueue = (pathAndQuery) => {
    const url = new URL(pathAndQuery, web)
    const file = fileOf(url)
    const into = file && isRunPage(file) ? deferred : queued
    if (file && !into.has(file)) into.set(file, url.pathname + url.search)
    return file
  }
  enqueue(base)
  for (const page of ['runs', 'flaky', 'suite-health', 'health', 'cost', 'test-cases']) {
    enqueue(`${base}/${page}`)
  }
  for (const test of await browserTestsOf(prisma, project)) enqueue(`${base}/tests/${test.id}`)
  for (const entry of analysed) {
    if (entry.project === project) enqueue(`${base}/tests/${entry.test.id}`)
  }

  const done = new Set()
  const tracesByTest = new Map()

  const allowed = (url) => {
    const rest = url.pathname.slice(base.length + 1)
    const trace = /^tests\/([0-9a-f-]{36})\/executions\//.exec(rest)
    if (trace && !queued.has(fileOf(url))) {
      const seen = tracesByTest.get(trace[1]) ?? 0
      if (seen >= MAX_TRACES_PER_TEST) return false
      tracesByTest.set(trace[1], seen + 1)
    }
    return true
  }

  const runPageLink = (url) => {
    const selected = selectedExecutionOf(url, base)
    const target = fileOf(selected ? new URL(selected.testPath, web) : url)
    if (!target || !done.has(target)) return null
    return { target, anchor: selected ? `#${selected.anchor}` : '' }
  }

  const renderPage = async (file, path) => {
    const response = await fetch(`${web}${path}`, { redirect: 'manual' })
    if (response.status !== 200) throw new Error(`${path}: answered ${response.status}`)
    const document = parsePage(await response.text())
    await collectStylesheets(document)

    const unneeded =
      'script, link[as="script"], link[rel="preload"], link[rel="stylesheet"], link[rel="icon"], meta[name="next-size-adjust"]'
    for (const element of document.querySelectorAll(unneeded)) element.remove()
    document.head.insertAdjacentHTML(
      'beforeend',
      `<link rel="stylesheet" href="${relativeLink(file, STYLESHEET)}"><link rel="icon" type="image/svg+xml" href="${relativeLink(file, ICON)}">`,
    )

    withoutLiveControls(document)

    let olderRunsUnlinked = false
    for (const link of document.querySelectorAll('a[href]')) {
      const href = link.getAttribute('href')
      if (href.startsWith('#')) continue
      if (/^https?:\/\//.test(href) && !href.startsWith(web)) continue
      const url = new URL(href, `${web}${path}`)
      if (isRunPage(file)) {
        const existing = runPageLink(url)
        if (existing) {
          link.setAttribute('href', `${relativeLink(file, existing.target)}${existing.anchor}`)
        } else unlink(link)
        continue
      }
      const selected = selectedExecutionOf(url, base)
      if (selected && fileOf(new URL(selected.testPath, web)) === file) {
        link.setAttribute('href', `#${selected.anchor}`)
        continue
      }
      const target = allowed(url) ? fileOf(url) : null
      if (!target) {
        if (isRunLink(url)) olderRunsUnlinked = true
        unlink(link)
        continue
      }
      enqueue(url.pathname + url.search)
      link.setAttribute('href', relativeLink(file, target))
    }

    if (isRunList(file) && olderRunsUnlinked) {
      document
        .querySelector('table')
        ?.closest('.card')
        ?.insertAdjacentHTML(
          'beforebegin',
          `<p class="muted snapshot-note">Only the ${RUN_PAGES_PER_PROJECT} most recent runs of this project have a page in this snapshot, so older rows do not open. A running instance opens every run.</p>`,
        )
    }

    for (const element of document.querySelectorAll('*')) {
      if (
        element.childElementCount === 0 &&
        element.textContent.trim().startsWith('Select a span')
      ) {
        element.textContent =
          'This is a static snapshot. A running instance shows the details of a span here.'
      }
    }

    const home = relativeLink(file, 'index.html')
    for (const brand of document.querySelectorAll('.brand')) {
      const link = document.createElement('a')
      link.setAttribute('href', home)
      link.setAttribute('style', 'color:inherit;text-decoration:none')
      link.append(...brand.childNodes)
      brand.append(link)
    }
    for (const nav of document.querySelectorAll('.nav')) {
      nav.insertAdjacentHTML('afterbegin', `<a href="${home}">All projects</a>`)
    }
    for (const user of document.querySelectorAll('.user')) {
      user.innerHTML = `<div class="muted">Snapshot of real CI results, rebuilt nightly.</div><a href="${project.repository ?? `https://github.com/${project.repo}`}">Source repository</a>`
    }
    const title = document.querySelector('.page-title')?.textContent.trim() || project.name
    document.title = `${title} · Flakemetry demo`

    const target = join(output, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, writePage(document))
    done.add(file)
  }

  const renderAll = async (pages) => {
    while ([...pages.keys()].some((file) => !done.has(file))) {
      const pending = [...pages.entries()].filter(([file]) => !done.has(file))
      for (let index = 0; index < pending.length; index += CONCURRENCY) {
        await Promise.all(
          pending.slice(index, index + CONCURRENCY).map(([file, path]) => renderPage(file, path)),
        )
      }
    }
  }
  await renderAll(queued)
  await renderAll(deferred)

  const badge = await fetch(`${api}/badge/${project.badgeToken}/health.json`)
  if (!badge.ok) throw new Error(`badge for ${project.slug}: ${badge.status}`)
  writeFileSync(join(output, project.slug, 'health.json'), await badge.text())

  process.stdout.write(`${project.slug}: ${done.size} page(s)\n`)
}

for (const project of projects) await snapshotProject(project)

const css = [...stylesheets.values()].join('\n')
if (/url\(\/_next\//.test(css)) {
  process.stderr.write('warning: the stylesheet refers to a file under /_next/\n')
}
const extra = readFileSync(new URL('./lib/overview.css', import.meta.url), 'utf8')
writeFileSync(join(output, STYLESHEET), `${css}\n${extra}`)
writeFileSync(join(output, 'index.html'), await renderOverview(prisma, projects, analysed))
await prisma.$disconnect()

const problems = []
const walk = async () => {
  const { globSync } = await import('node:fs')
  return globSync('**/*.html', { cwd: output })
}
const pages = await walk()

const linkedRows = new Set()
for (const page of pages) {
  for (const [, row] of readFileSync(join(output, page), 'utf8').matchAll(/#(execution-[^"]+)"/g)) {
    linkedRows.add(row)
  }
}
for (const page of pages) {
  const html = readFileSync(join(output, page), 'utf8')
  const pruned = html.replace(/ id="(execution-[^"]+)"/g, (id, row) =>
    linkedRows.has(row) ? id : '',
  )
  if (pruned !== html) writeFileSync(join(output, page), pruned)
}

for (const page of pages) {
  await releaseParsedPages()
  const html = readFileSync(join(output, page), 'utf8')
  if (/fmk_[a-z0-9]{8,}/i.test(html)) problems.push(`${page}: has something like an ingest token`)
  if (/bdg_[a-z0-9]{8,}/i.test(html)) problems.push(`${page}: has a badge token`)
  const document = parsePage(html)
  for (const name of refusedElements(document)) problems.push(`${page}: has a ${name}`)
  if (pointsAtApp(document, web)) problems.push(`${page}: points at the app`)
  const pagerTexts = [...document.querySelectorAll('.pager span')]
  if (pagerTexts.some((element) => element.textContent.includes('Next page'))) {
    problems.push(`${page}: has a dead "Next page"`)
  }
  const unopened = [...document.querySelectorAll('tbody tr')].filter(
    (row) => !row.querySelector('a.run-link'),
  )
  if (/\/runs(-[0-9a-f]{8})?\.html$/.test(page) && unopened.length > 0) {
    if (!document.querySelector('.snapshot-note')) {
      problems.push(`${page}: ${unopened.length} run(s) do not open and the page does not say why`)
    }
  }
  for (const element of document.querySelectorAll('a[href], link[href]')) {
    const href = element.getAttribute('href')
    if (/^https?:\/\//.test(href) || href.startsWith('#')) continue
    const [path, anchor] = href.split('#')
    const resolved = join(dirname(join(output, page)), path)
    if (!existsSync(resolved)) problems.push(`${page}: broken link ${href}`)
    else if (anchor && !readFileSync(resolved, 'utf8').includes(`id="${anchor}"`)) {
      problems.push(`${page}: links to #${anchor}, which ${path} does not have`)
    }
  }
}

if (problems.length > 0) {
  for (const problem of problems.slice(0, 40)) process.stderr.write(`${problem}\n`)
  process.stderr.write(`${problems.length} problem(s) in the snapshot\n`)
  process.exit(1)
}
process.stdout.write(`snapshot of ${pages.length} page(s) is clean\n`)
