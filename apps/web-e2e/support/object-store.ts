import { createServer } from 'node:http'

import { STORE_URL } from './addresses'

export const SCREENSHOT = {
  name: 'checkout-failed.png',
  contentType: 'image/png',
  width: 64,
  height: 36,
  body: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAOklEQVR42u3PQQkAAAgEsGtmL4Oaxww+hcEKLNXzWgQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEbhbxxAfTjgS+TQAAAABJRU5ErkJggg==',
    'base64',
  ),
}

const EMPTY_LISTING = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><KeyCount>0</KeyCount><IsTruncated>false</IsTruncated></ListBucketResult>`

export const startObjectStore = async (): Promise<() => Promise<void>> => {
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', STORE_URL)
    if (searchParams.has('list-type')) {
      response.writeHead(200, { 'content-type': 'application/xml' }).end(EMPTY_LISTING)
      return
    }
    if (!searchParams.has('X-Amz-Signature')) {
      response.writeHead(403).end()
      return
    }
    if (!pathname.endsWith(`/${SCREENSHOT.name}`)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-type': SCREENSHOT.contentType }).end(SCREENSHOT.body)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(Number(new URL(STORE_URL).port), resolve)
  })

  return () =>
    new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
}
