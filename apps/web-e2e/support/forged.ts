import type { APIResponse, Page, Request } from '@playwright/test'

const submitWithoutReachingTheServer = async (
  page: Page,
  submit: () => Promise<void>,
): Promise<Request> => {
  let sent: Request | undefined
  await page.route('**/*', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    sent = route.request()
    return route.fulfill({ status: 503, body: '' })
  })
  const answered = page.waitForResponse((response) => response.request().method() === 'POST')
  await submit()
  await answered
  await page.unroute('**/*')
  if (!sent) throw new Error('The page sent no form.')
  return sent
}

export const sendTheFormOf = async (
  page: Page,
  submit: () => Promise<void>,
  forger: Page,
): Promise<APIResponse> => {
  const request = await submitWithoutReachingTheServer(page, submit)
  const headers = await request.allHeaders()
  const body = request.postDataBuffer()
  if (!body) throw new Error('The form had no body to send again.')
  return forger.request.post(request.url(), {
    headers: {
      accept: headers.accept ?? '*/*',
      'content-type': headers['content-type'] ?? '',
      'next-action': headers['next-action'] ?? '',
      origin: new URL(request.url()).origin,
    },
    data: body,
  })
}
