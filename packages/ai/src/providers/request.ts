import { z } from 'zod'

export const DEFAULT_TEMPERATURE = 0
export const MAX_TEMPERATURE = 2

const temperatureSchema = z.number().min(0).max(MAX_TEMPERATURE)

export const parseTemperature = (raw: string | undefined): number | undefined => {
  const text = raw?.trim()
  if (!text) return undefined
  const parsed = temperatureSchema.safeParse(Number(text))
  return parsed.success ? parsed.data : undefined
}

export const requestSignal = (timeoutMs: number, signal?: AbortSignal): AbortSignal =>
  signal
    ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])
    : AbortSignal.timeout(timeoutMs)
