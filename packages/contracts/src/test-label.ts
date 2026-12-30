import type { JsonRecord } from './common'
import { SPAN_ATTR } from './otel'

const MAX_PARAMS_LENGTH = 120
const SHOWN_HASH_LENGTH = 8

export interface LabeledTest {
  title: string
  params?: JsonRecord | null
  variant?: string | null
}

export const paramsText = (params: JsonRecord | null | undefined): string | null => {
  const { [SPAN_ATTR.paramsHash]: hash, ...shown } = params ?? {}
  const texts = Object.entries(shown).map(([key, value]) =>
    key === 'variant' && typeof value === 'string' ? value : `${key}=${JSON.stringify(value)}`,
  )
  if (typeof hash === 'string') texts.push(hash.slice(0, SHOWN_HASH_LENGTH))
  return texts.join(', ') || null
}

const cut = (text: string): string =>
  text.length <= MAX_PARAMS_LENGTH
    ? text
    : `${text.slice(0, MAX_PARAMS_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}…`

export const testLabel = ({ title, params, variant }: LabeledTest): string => {
  const text = paramsText(params) ?? variant
  return text ? `${title} · ${cut(text)}` : title
}
