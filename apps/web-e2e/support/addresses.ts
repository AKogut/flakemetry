const onThisMachine = (host: string, port: string): string => `http://${host}:${port}`

const STORE_PORT = process.env.E2E_STORE_PORT ?? '9010'

export const DASHBOARD_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3000'
export const API_URL = onThisMachine('localhost', process.env.E2E_API_PORT ?? '4010')
export const STORE_URL = onThisMachine('127.0.0.1', STORE_PORT)
export const PUBLIC_STORE_URL = onThisMachine('localhost', STORE_PORT)
export const PUBLIC_DASHBOARD_URL = 'https://dashboard.e2e.flakemetry.test'
