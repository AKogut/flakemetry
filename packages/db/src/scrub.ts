import { type JsonRecord, RESOURCE_ATTR, SPAN_ATTR } from '@flakemetry/contracts'
import { hashParams, isSecretName, scrubSecrets } from '@flakemetry/core'

export { scrubSecrets }

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const REFUSED_BY_POSTGRES = /[\0\p{Surrogate}]/gu
const REPLACEMENT_CHARACTER = '\ufffd'

const storableText = (text: string): string =>
  text.replace(REFUSED_BY_POSTGRES, REPLACEMENT_CHARACTER)

const storableValue = (value: unknown): unknown => {
  if (typeof value === 'string') return storableText(value)
  if (Array.isArray(value)) return value.map(storableValue)
  if (!isObject(value) || value instanceof Date) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [storableText(key), storableValue(entry)]),
  )
}

export const storable = <Value>(value: Value): Value => storableValue(value) as Value

const REDACTED = '[REDACTED]'

type Scrub = (value: unknown) => unknown

const mapped = (items: unknown[], change: Scrub): unknown[] => {
  const changed = items.map((item) => change(item))
  return changed.some((item, index) => item !== items[index]) ? changed : items
}

const mappedFields = (record: Json, change: (value: unknown, key: string) => unknown): Json => {
  let changed: Json | null = null
  for (const key of Object.keys(record)) {
    const value = change(record[key], key)
    if (value !== record[key]) (changed ??= { ...record })[key] = value
  }
  return changed ?? record
}

const redactedValue: Scrub = (value) => {
  if (typeof value === 'string') return value && REDACTED
  if (typeof value === 'number') return REDACTED
  if (Array.isArray(value)) return mapped(value, redactedValue)
  return isObject(value) ? mappedFields(value, redactedValue) : value
}

const scrubValue: Scrub = (value) => {
  if (typeof value === 'string') return scrubSecrets(value)
  if (Array.isArray(value)) return mapped(value, scrubValue)
  return isObject(value) ? mappedFields(value, scrubNamed) : value
}

const scrubNamed = (value: unknown, name: string): unknown =>
  isSecretName(name) ? redactedValue(value) : scrubValue(value)

const scrubFields = (scrubbers: Record<string, Scrub>): Scrub => {
  const fields = Object.entries(scrubbers)
  return (holder) => {
    if (!isObject(holder)) return holder
    let changed: Json | null = null
    for (const [field, scrub] of fields) {
      const value = scrub(holder[field])
      if (value !== holder[field]) (changed ??= { ...holder })[field] = value
    }
    return changed ?? holder
  }
}

const scrubEach =
  (scrub: Scrub): Scrub =>
  (items) =>
    Array.isArray(items) ? mapped(items, scrub) : items

const scrubError = scrubFields({ type: scrubValue, message: scrubValue, stack: scrubValue })

const scrubArtifact = scrubFields({ name: scrubValue, path: scrubValue })

const scrubParams: Scrub = (params) => {
  const scrubbed = scrubValue(params)
  return scrubbed !== params && isObject(scrubbed)
    ? { ...scrubbed, [SPAN_ATTR.paramsHash]: hashParams(params as JsonRecord) }
    : scrubbed
}

const scrubSpan = scrubFields({ name: scrubValue, attributes: scrubValue, error: scrubError })

const scrubExecution = scrubFields({
  params: scrubParams,
  error: scrubError,
  artifacts: scrubEach(scrubArtifact),
  attributes: scrubValue,
  spans: scrubEach(scrubSpan),
})

/**
 * Takes credentials out of every free text of an ingest batch: errors, spans, attributes,
 * parameters and the names of files. The title, the suite and the file path of a test stay,
 * because they are what the test is known by. Anything that is not a batch comes back as it was.
 */
export const scrubBatch = <Batch>(batch: Batch): Batch =>
  isObject(batch) && Array.isArray(batch.executions)
    ? ({ ...batch, executions: batch.executions.map(scrubExecution) } as Batch)
    : batch

const inJson =
  (scrub: Scrub): Scrub =>
  (text) => {
    try {
      const value: unknown = JSON.parse(text as string)
      const scrubbed = scrub(value)
      return scrubbed === value ? text : JSON.stringify(scrubbed)
    } catch {
      return scrubValue(text)
    }
  }

const keep: Scrub = (text) => text

const OTLP_TEXTS = new Map<unknown, Scrub>([
  ...Object.values(RESOURCE_ATTR).map((key) => [key, keep] as const),
  ...Object.values(SPAN_ATTR).map((key) => [key, keep] as const),
  [SPAN_ATTR.params, inJson(scrubParams)],
  [SPAN_ATTR.artifacts, inJson(scrubEach(scrubArtifact))],
])

const scrubOtlpValue = scrubFields({
  stringValue: scrubValue,
  arrayValue: scrubFields({ values: scrubEach((item) => scrubOtlpValue(item)) }),
  kvlistValue: scrubFields({ values: scrubEach((entry) => scrubOtlpAttribute(entry)) }),
})

const NOT_SECRET_ON_ITS_OWN = ['stringValue', 'boolValue']

const isSecretValue = (value: Json): boolean =>
  Boolean(value.stringValue) ||
  Object.keys(value).some((kind) => !NOT_SECRET_ON_ITS_OWN.includes(kind))

const scrubOtlpAttribute: Scrub = (attribute) => {
  if (!isObject(attribute) || !isObject(attribute.value)) return attribute
  const { key, value } = attribute
  const scrubText = OTLP_TEXTS.get(key)
  const isSecret = typeof key === 'string' && isSecretName(key) && isSecretValue(value)
  if (isSecret && !scrubText) return { ...attribute, value: { stringValue: REDACTED } }
  const scrubbed = scrubText
    ? scrubFields({ stringValue: scrubText })(value)
    : scrubOtlpValue(value)
  return scrubbed === value ? attribute : { ...attribute, value: scrubbed }
}

const scrubOtlpAttributes = scrubEach(scrubOtlpAttribute)

export const scrubResources = <Attributes>(
  resources: Record<string, Attributes>,
): Record<string, Attributes> =>
  Object.fromEntries(
    Object.entries(resources).map(([key, attributes]) => [
      key,
      scrubOtlpAttributes(attributes) as Attributes,
    ]),
  )

/** The same for an OTLP span held until its run is whole, whose errors are exception events. */
export const scrubStagedSpan = <Span>(span: Span): Span => scrubSpanFields(span) as Span

const scrubSpanFields = scrubFields({
  name: scrubValue,
  attributes: scrubOtlpAttributes,
  events: scrubEach(scrubFields({ name: scrubValue, attributes: scrubOtlpAttributes })),
})
