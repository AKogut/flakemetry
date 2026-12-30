import { JSDOM } from 'jsdom'

export const testCaseIdOf = (title) => {
  const match = /TC[-_]([A-Z]+)[-_](\d{3})/.exec(title)
  return match ? `TC-${match[1]}-${match[2]}` : null
}

export const relativeLink = (fromFile, toFile) => {
  const from = fromFile.split('/').slice(0, -1)
  const to = toFile.split('/')
  let shared = 0
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared += 1
  const up = from.slice(shared).map(() => '..')
  return [...up, ...to.slice(shared)].join('/') || toFile
}

export const pageFileFor = (url, projectBase, slug, fingerprintById, limits = {}) => {
  if (url.pathname === projectBase && url.search === '') return `${slug}/overview.html`
  if (!url.pathname.startsWith(`${projectBase}/`)) return null
  const rest = url.pathname.slice(projectBase.length + 1)
  const query = [...url.searchParams.keys()]

  if (['suite-health', 'health', 'cost', 'test-cases'].includes(rest) && query.length === 0) {
    return `${slug}/${rest}.html`
  }
  const run = /^runs\/([0-9a-f-]{36})$/.exec(rest)
  if (run) {
    return query.length === 0 && limits.runPages?.has(run[1])
      ? `${slug}/runs/${run[1].slice(0, 8)}.html`
      : null
  }
  if (rest === 'runs') {
    if (query.length === 0) return `${slug}/runs.html`
    const cursor = url.searchParams.get('cursor')
    if (query.length === 1 && cursor && limits.allowCursor !== false) {
      return `${slug}/runs-${cursor.slice(0, 8)}.html`
    }
    return null
  }
  if (rest === 'flaky') {
    if (query.length === 0) return `${slug}/flaky.html`
    const filter = url.searchParams.get('filter')
    return query.length === 1 && filter ? `${slug}/flaky-${filter}.html` : null
  }

  const test = /^tests\/([0-9a-f-]{36})$/.exec(rest)
  if (test && query.length === 0) {
    const fingerprint = fingerprintById.get(test[1])
    return fingerprint ? `${slug}/tests/${fingerprint}.html` : null
  }
  const trace = /^tests\/([0-9a-f-]{36})\/executions\/([0-9a-f-]{36})$/.exec(rest)
  if (trace && query.length === 0) {
    const fingerprint = fingerprintById.get(trace[1])
    return fingerprint ? `${slug}/tests/${fingerprint}-${trace[2].slice(0, 8)}.html` : null
  }
  return null
}

export const selectedExecutionOf = (url, projectBase) => {
  if (!url.pathname.startsWith(`${projectBase}/`)) return null
  const test = /^tests\/([0-9a-f-]{36})$/.exec(url.pathname.slice(projectBase.length + 1))
  const executionId = url.searchParams.get('execution')
  if (!test || !executionId || [...url.searchParams.keys()].length !== 1) return null
  return /^[0-9a-f-]{36}$/.test(executionId)
    ? { testPath: url.pathname, anchor: `execution-${executionId}` }
    : null
}

const { DOMParser } = new JSDOM('').window

export const parsePage = (html) => new DOMParser().parseFromString(html, 'text/html')

export const writePage = (page) => `<!DOCTYPE html>${page.documentElement.outerHTML}`

export const withoutLiveControls = (page) => {
  for (const control of page.querySelectorAll('[data-live]')) control.remove()
  for (const column of page.querySelectorAll('.column[tabindex]')) {
    column.setAttribute('tabindex', '0')
  }
  for (const row of page.querySelectorAll('button.wf-row')) {
    const text = page.createElement('div')
    text.className = row.className
    text.append(...row.childNodes)
    row.replaceWith(text)
  }
}

const KEPT_ON_A_COLUMN = ['class', 'style', 'aria-label', 'tabindex']

export const unlink = (link) => {
  const text = link.ownerDocument.createElement('span')
  if (link.classList.contains('column')) {
    text.setAttribute('role', 'img')
    for (const name of KEPT_ON_A_COLUMN) {
      if (link.hasAttribute(name)) text.setAttribute(name, link.getAttribute(name))
    }
  }
  text.append(...link.childNodes)
  link.replaceWith(text)
}

export const everyElement = (root) =>
  [...root.querySelectorAll('*')].flatMap((element) =>
    element.localName === 'template' ? [element, ...everyElement(element.content)] : [element],
  )

export const refusedElements = (page) => {
  const names = new Set(everyElement(page).map((element) => element.localName))
  return ['script', 'form'].filter((name) => names.has(name))
}

const ADDRESS_ATTRIBUTES = ['href', 'src', 'srcset', 'action', 'formaction', 'poster', 'content']

export const pointsAtApp = (page, web) =>
  everyElement(page)
    .flatMap((element) => ADDRESS_ATTRIBUTES.map((name) => element.getAttribute(name) ?? ''))
    .some((address) => address.includes(web) || /(^|[\s=,])\/sign-in(?![\w-])/.test(address))

export const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
