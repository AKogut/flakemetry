import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ACCEPTED_CHANGES = new URL('../apps/api/accepted-api-changes.json', import.meta.url)

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']
const LOWER_BOUNDS = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems', 'minProperties']
const UPPER_BOUNDS = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties']
const ANY_TYPE = ['string', 'number', 'boolean', 'null', 'object', 'array']
const SCOPES = /\btoken carrying the ((?:"[a-z]+"(?:,? or the |, )?)+) scope/

const show = (value) => JSON.stringify(value)

const at = (place, step) =>
  place === '' ? step : `${place}${step.startsWith('[') ? '' : '.'}${step}`

const resolved = (schema, document) => {
  let node = schema
  while (typeof node?.$ref === 'string') {
    const target = node.$ref
      .replace(/^#\//, '')
      .split('/')
      .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'))
      .reduce((parent, part) => parent?.[part], document)
    if (target === undefined) throw new Error(`${node.$ref} leads nowhere`)
    node = target
  }
  return node === true || node === undefined ? {} : node
}

const typeOfValue = (value) => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const shapesOf = (schema, document) => {
  const node = resolved(schema, document)
  if (node.allOf) throw new Error('allOf is not compared yet: add it to openapi-compatibility.mjs')
  const union = node.anyOf ?? node.oneOf
  if (union) return union.flatMap((entry) => shapesOf(entry, document))

  const values = 'const' in node ? [node.const] : node.enum
  if (values) {
    const types = [...new Set(values.map(typeOfValue))]
    return types.map((type) => ({
      ...node,
      type,
      values: values.filter((value) => typeOfValue(value) === type),
    }))
  }
  if (node.type === undefined) {
    const isObject = 'properties' in node || 'additionalProperties' in node
    return [{ ...node, type: isObject ? 'object' : 'any' }]
  }
  return [node.type].flat().map((type) => ({ ...node, type }))
}

const isSameType = (given, taken) =>
  taken.type === 'any' ||
  given.type === taken.type ||
  (given.type === 'integer' && taken.type === 'number') ||
  (given.type === 'number' && given.values?.every(Number.isInteger) && taken.type === 'integer')

const nameOf = ({ type, values, format }) =>
  values ? values.map(show).join(' or ') : format ? `${type} (${format})` : type

const lowest = (schema, key) => schema[key] ?? (/^min[A-Z]/.test(key) ? 0 : -Infinity)

const compareLimits = (given, taken, place) => {
  const tighter = [
    ...LOWER_BOUNDS.filter((key) => key in taken && lowest(given, key) < taken[key]),
    ...UPPER_BOUNDS.filter((key) => key in taken && !(given[key] <= taken[key])),
  ]
  const found = tighter.map((key) => ({
    place,
    what: `${key} is ${taken[key]} now, it was ${given[key] ?? 'not limited'}`,
  }))
  if ('pattern' in taken && given.pattern !== taken.pattern) {
    found.push({ place, what: `it has to match ${taken.pattern} now` })
  }
  return found
}

const compareObjects = (given, taken, place, context) => {
  const { isAnswer } = context
  const [before, after] = isAnswer ? [taken, given] : [given, taken]
  const old = before.properties ?? {}
  const now = after.properties ?? {}
  const found = []

  for (const name of Object.keys(old)) {
    const field = at(place, name)
    if (!(name in now)) {
      found.push({ place: field, what: isAnswer ? 'it is gone' : 'it is not taken any more' })
      continue
    }
    const [from, to] = isAnswer ? [now[name], old[name]] : [old[name], now[name]]
    found.push(...compareSchemas(from, to, field, context))
  }

  const promised = new Set(given.required)
  for (const name of taken.required ?? []) {
    if (promised.has(name) || (isAnswer && !(name in now))) continue
    found.push({
      place: at(place, name),
      what: isAnswer ? 'it can be missing now' : 'it is required now',
    })
  }

  const extra = [given.additionalProperties, taken.additionalProperties]
  if (extra.every((schema) => typeof schema === 'object')) {
    found.push(...compareSchemas(extra[0], extra[1], at(place, '*'), context))
  } else if (!isAnswer && extra[1] === false && extra[0] !== false) {
    found.push({ place, what: 'a field that is not described is refused now' })
  }
  return found
}

const compareShapes = (given, taken, place, context) => {
  if (taken.type === 'any') return []
  if (!isSameType(given, taken)) {
    const [before, after] = context.isAnswer ? [taken, given] : [given, taken]
    return [
      { place, what: `it is ${nameOf(after)} now, it was ${nameOf(before)}`, otherType: true },
    ]
  }

  const found = []
  if (taken.values) {
    if (!given.values) {
      const [before, after] = context.isAnswer ? [taken, given] : [given, taken]
      found.push({ place, what: `it is ${nameOf(after)} now, it was ${nameOf(before)}` })
    } else {
      const unknown = given.values.filter((value) => !taken.values.includes(value))
      if (unknown.length > 0) {
        const what = context.isAnswer
          ? `it can be ${unknown.map(show).join(' or ')} now`
          : `${unknown.map(show).join(' and ')} is not taken any more`
        found.push({ place, what, isNote: context.isAnswer })
      }
    }
  }
  if (taken.format !== undefined && given.format !== taken.format && !given.values) {
    const [before, after] = context.isAnswer ? [taken, given] : [given, taken]
    found.push({ place, what: `it is ${nameOf(after)} now, it was ${nameOf(before)}` })
  }
  if (!context.isAnswer && !given.values) found.push(...compareLimits(given, taken, place))
  if (given.type === 'object') found.push(...compareObjects(given, taken, place, context))
  if (given.type === 'array') {
    found.push(...compareSchemas(given.items ?? {}, taken.items ?? {}, `${place}[]`, context))
  }
  return found
}

const weightOf = (found) =>
  found.reduce((sum, { isNote, otherType }) => sum + (otherType ? 1_000 : isNote ? 0.01 : 1), 0)

const tellApart = (given, taken) =>
  Object.entries(given.properties ?? {}).some(([name, schema]) => {
    const other = taken.properties?.[name]
    return schema?.const !== undefined && other?.const !== undefined && schema.const !== other.const
  })

const compareSchemas = (given, taken, place, context) => {
  const pair = `${given?.$ref} ${taken?.$ref}`
  const isKnown = given?.$ref && taken?.$ref && context.open.has(pair)
  if (isKnown) return []
  const inside = { ...context, open: new Set(context.open).add(pair) }

  const accepted = shapesOf(taken, context.taken)
  if (accepted.some(({ type }) => type === 'any')) return []
  return shapesOf(given, context.given)
    .flatMap((shape) =>
      shape.type === 'any'
        ? ANY_TYPE.filter((type) => !accepted.some((other) => other.type === type)).length > 0
          ? [{ ...shape, type: 'any value' }]
          : []
        : [shape],
    )
    .flatMap((shape) => {
      const related = accepted.filter((other) => !tellApart(shape, other))
      const candidates = related.length > 0 ? related : accepted
      return candidates
        .map((other) => compareShapes(shape, other, place, inside))
        .reduce((best, found) => (weightOf(found) < weightOf(best) ? found : best))
    })
}

const compareContents = (before = {}, after = {}, place, compare) =>
  Object.entries(before).flatMap(([type, { schema }]) => {
    if (!(type in after)) return [{ place, what: `${type} is gone` }]
    return schema === undefined ? [] : compare(schema, after[type].schema)
  })

const compareAnswers = (before, after, context) =>
  Object.entries(before.responses ?? {}).flatMap(([status, answer]) => {
    const now = after.responses?.[status]
    if (!now) return [{ place: status, what: 'this status is gone' }]
    return compareContents(answer.content, now.content, status, (old, current) =>
      compareSchemas(current ?? {}, old, '', {
        isAnswer: true,
        given: context.after,
        taken: context.before,
        open: new Set(),
      }).map((found) => ({ ...found, place: [status, found.place].filter(Boolean).join(' ') })),
    )
  })

const compareRequests = (before, after, context) => {
  const inside = { isAnswer: false, given: context.before, taken: context.after, open: new Set() }
  const found = []
  const keyOf = (parameter) => `${parameter.in} ${parameter.name}`
  const old = new Map((before.parameters ?? []).map((each) => [keyOf(each), each]))
  const now = new Map((after.parameters ?? []).map((each) => [keyOf(each), each]))
  for (const [key, parameter] of old) {
    const place = `${parameter.in} parameter ${parameter.name}`
    const current = now.get(key)
    if (!current) {
      found.push({ place, what: 'it is not taken any more' })
      continue
    }
    found.push(...compareSchemas(parameter.schema ?? {}, current.schema ?? {}, place, inside))
  }
  for (const [key, parameter] of now) {
    if (!parameter.required || old.get(key)?.required) continue
    found.push({
      place: `${parameter.in} parameter ${parameter.name}`,
      what: 'it is required now',
    })
  }

  const body = after.requestBody
  if (body?.required && !before.requestBody?.required) {
    found.push({ place: 'body', what: 'it is required now' })
  }
  if (before.requestBody && !body) found.push({ place: 'body', what: 'it is not taken any more' })
  if (before.requestBody && body) {
    found.push(
      ...compareContents(before.requestBody.content, body.content, 'body', (sent, current) =>
        compareSchemas(sent, current ?? {}, '', inside).map((each) => ({
          ...each,
          place: ['body', each.place].filter(Boolean).join(' '),
        })),
      ),
    )
  }
  return found
}

const isOpen = ({ security }, document) => (security ?? document.security ?? []).length === 0

const scopesOf = ({ description = '' }) => {
  const [, listed] = SCOPES.exec(description) ?? []
  return listed ? [...listed.matchAll(/"([a-z]+)"/g)].map(([, scope]) => scope) : null
}

const compareAccess = (before, after, context) => {
  if (isOpen(after, context.after)) return []
  if (isOpen(before, context.before)) return [{ place: 'token', what: 'it is required now' }]
  const now = scopesOf(after)
  if (now === null) return []
  const old = scopesOf(before)
  if (old === null) return [{ place: 'token', what: `it needs the scope ${now.join(' or ')} now` }]
  return old
    .filter((scope) => !now.includes(scope))
    .map((scope) => ({ place: 'token', what: `the scope ${scope} is not enough any more` }))
}

const compareNames = (before, after) =>
  before.operationId && before.operationId !== after.operationId
    ? [
        {
          place: 'operationId',
          what: `it is ${after.operationId ?? 'gone'} now, it was ${before.operationId}`,
        },
      ]
    : []

export const compareDocuments = (before, after) => {
  const context = { before, after }
  const found = Object.entries(before.paths ?? {}).flatMap(([path, operations]) =>
    METHODS.filter((method) => method in operations).flatMap((method) => {
      const operation = operations[method]
      const current = after.paths?.[path]?.[method]
      const endpoint = `${method.toUpperCase()} ${path}`
      if (!current) return [{ endpoint, place: '', what: 'this endpoint is gone' }]
      return [
        ...compareNames(operation, current),
        ...compareAccess(operation, current, context),
        ...compareRequests(operation, current, context),
        ...compareAnswers(operation, current, context),
      ].map((each) => ({ endpoint, ...each }))
    }),
  )

  const lines = { breaks: new Set(), notes: new Set() }
  for (const { endpoint, place, what, isNote } of found) {
    const line = `${[endpoint, place].filter(Boolean).join(', ')}: ${what}`
    lines[isNote ? 'notes' : 'breaks'].add(line)
  }
  return { breaks: [...lines.breaks], notes: [...lines.notes] }
}

export const sortOut = ({ breaks, notes }, { release, accepted }) => {
  const reasons = accepted.release === release ? accepted.changes : {}
  return {
    breaks: breaks.filter((line) => !Object.hasOwn(reasons, line)),
    notes,
    accepted: breaks
      .filter((line) => Object.hasOwn(reasons, line))
      .map((line) => `${line}. Accepted: ${reasons[line]}`),
    unused: Object.keys(reasons).filter((line) => !breaks.includes(line)),
  }
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [release, before, after] = process.argv.slice(2)
  if (!release || !before || !after) {
    process.stderr.write(
      'usage: node scripts/openapi-compatibility.mjs <release> <its document> <the new document>\n',
    )
    process.exit(2)
  }
  const found = sortOut(compareDocuments(readJson(before), readJson(after)), {
    release,
    accepted: readJson(ACCEPTED_CHANGES),
  })
  const inActions = process.env.GITHUB_ACTIONS === 'true'
  const print = (level, lines) => {
    const prefix = inActions ? `::${level}::` : `${level}: `
    for (const line of lines) process.stdout.write(`${prefix}${line}\n`)
  }
  print('notice', [...found.notes, ...found.accepted])
  print(
    'error',
    found.unused.map((line) => `"${line}" is accepted, but it is not a change. Remove it`),
  )
  print('error', found.breaks)
  if (found.breaks.length + found.unused.length > 0) {
    process.stdout.write(
      `A client that works with ${release} can stop working. apps/docs/contributing/development.md says what to do.\n`,
    )
    process.exitCode = 1
  } else {
    process.stdout.write(`A client that works with ${release} goes on working.\n`)
  }
}
