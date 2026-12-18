import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { flakemetryConfigSchema, type NotificationRouting } from '@flakemetry/contracts'
import { parse } from 'yaml'

import { trimTrailingSlashes } from './endpoint'
import { describeRefusal } from './refusal'
import { Requests } from './requests'

const CONFIG_FILENAMES = ['flakemetry.yml', 'flakemetry.yaml']

export interface FindRoutingDeps {
  readFile?: (absolutePath: string) => string
  exists?: (absolutePath: string) => boolean
}

export const findNotificationRouting = (
  startDir: string,
  deps: FindRoutingDeps = {},
): NotificationRouting | null => {
  const readFile = deps.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  const exists = deps.exists ?? ((path: string) => existsSync(path))

  let dir = startDir
  for (let depth = 0; depth < 8; depth += 1) {
    for (const filename of CONFIG_FILENAMES) {
      const candidate = join(dir, filename)
      if (exists(candidate)) {
        const config = flakemetryConfigSchema.parse(parse(readFile(candidate)))
        return config.notifications
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

export interface UploadRoutingParams {
  endpoint: string
  token: string
  routing: NotificationRouting
  fetchImpl?: typeof fetch
  timeoutMs?: number
  requests?: Requests
  onRefused?: (reason: string) => void
}

export const uploadNotificationRouting = async (params: UploadRoutingParams): Promise<boolean> => {
  const { timeoutMs, fetchImpl } = params
  const requests = params.requests ?? new Requests({ timeoutMs, fetchImpl })
  const endpoint = trimTrailingSlashes(params.endpoint)
  const headers = {
    authorization: `Bearer ${params.token}`,
    'content-type': 'application/json',
  }
  return requests.send(
    `${endpoint}/v1/notifications/routing`,
    { method: 'PUT', headers, body: JSON.stringify(params.routing) },
    async (response) => {
      if (!response.ok) params.onRefused?.(await describeRefusal(response, params.token))
      return response.ok
    },
  )
}
