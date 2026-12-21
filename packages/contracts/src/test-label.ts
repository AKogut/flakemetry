import type { JsonRecord } from './common'

const MAX_PARAMS_LENGTH = 120

export interface LabeledTest {
  title: string
  params?: JsonRecord | null
  variant?: string | null
}

export const paramsText = (params: JsonRecord | null | undefined): string | null =>
  Object.entries(params ?? {})
    .map(([key, value]) =>
      key === 'variant' && typeof value === 'string' ? value : `${key}=${JSON.stringify(value)}`,
    )
    .join(', ') || null

const cut = (text: string): string =>
  text.length <= MAX_PARAMS_LENGTH
    ? text
    : `${text.slice(0, MAX_PARAMS_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}…`

export const testLabel = ({ title, params, variant }: LabeledTest): string => {
  const text = paramsText(params) ?? variant
  return text ? `${title} · ${cut(text)}` : title
}
