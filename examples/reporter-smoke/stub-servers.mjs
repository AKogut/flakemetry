import { createServer } from 'node:http'

const listen = async (handler) => {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: server.address().port, close: () => server.close() }
}

const bodyOf = async (request) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

const answer = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

export const startIngest = async () => {
  const batches = []
  const exports = []
  const server = await listen(async (request, response) => {
    const body = await bodyOf(request)
    if (request.url === '/v1/traces') {
      exports.push(...JSON.parse(body).resourceSpans)
      return answer(response, 200, {})
    }
    if (request.url !== '/v1/ingest') return answer(response, 202, { items: [] })
    const batch = JSON.parse(body)
    batches.push(batch)
    const ack = { receiptId: 'receipt-1', acceptedExecutions: batch.executions.length }
    return answer(response, 202, ack)
  })
  return { ...server, batches, exports }
}

export const startWebDriver = async () => {
  let sessions = 0
  return listen(async (request, response) => {
    await bodyOf(request)
    if (request.method !== 'POST' || !request.url.endsWith('/session')) {
      return answer(response, 200, { value: null })
    }
    sessions += 1
    const capabilities = { browserName: 'chrome', browserVersion: '1', platformName: 'linux' }
    return answer(response, 200, { value: { sessionId: `session-${sessions}`, capabilities } })
  })
}
