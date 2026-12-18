import { EXCEPTION_EVENT } from '@flakemetry/contracts'
import { scrubSecrets } from '@flakemetry/core'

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

const scrubField = (record: Json, field: string): Json =>
  typeof record[field] === 'string' ? { ...record, [field]: scrubSecrets(record[field]) } : record

const scrubErrorOf = (holder: unknown): unknown =>
  isObject(holder) && isObject(holder.error)
    ? { ...holder, error: scrubField(scrubField(holder.error, 'message'), 'stack') }
    : holder

const scrubExecution = (execution: unknown): unknown => {
  const scrubbed = scrubErrorOf(execution)
  return isObject(scrubbed) && Array.isArray(scrubbed.spans)
    ? { ...scrubbed, spans: scrubbed.spans.map(scrubErrorOf) }
    : scrubbed
}

/**
 * Takes credentials out of every error of an ingest batch: an execution's own and its spans'.
 * Anything that is not a batch comes back as it was.
 */
export const scrubBatch = <Batch>(batch: Batch): Batch =>
  isObject(batch) && Array.isArray(batch.executions)
    ? ({ ...batch, executions: batch.executions.map(scrubExecution) } as Batch)
    : batch

const ERROR_ATTRIBUTES: readonly unknown[] = [EXCEPTION_EVENT.message, EXCEPTION_EVENT.stacktrace]

const scrubAttribute = (attribute: unknown): unknown =>
  isObject(attribute) && ERROR_ATTRIBUTES.includes(attribute.key) && isObject(attribute.value)
    ? { ...attribute, value: scrubField(attribute.value, 'stringValue') }
    : attribute

const scrubEvent = (event: unknown): unknown =>
  isObject(event) && event.name === EXCEPTION_EVENT.name && Array.isArray(event.attributes)
    ? { ...event, attributes: event.attributes.map(scrubAttribute) }
    : event

/** The same for an OTLP span held until its run is whole, whose errors are exception events. */
export const scrubStagedSpan = <Span>(span: Span): Span =>
  isObject(span) && Array.isArray(span.events)
    ? ({ ...span, events: span.events.map(scrubEvent) } as Span)
    : span
