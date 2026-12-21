import type { z } from 'zod'

export const explain = ({ issues }: z.ZodError): string =>
  issues
    .map(({ path, message }) => (path.length > 0 ? `${path.join('.')}: ${message}` : message))
    .join('; ')

export const seeTheLog = (requestId: string | undefined): string =>
  `the server could not answer this request. Its log has the reason${requestId ? ` under ${requestId}` : ''}`
