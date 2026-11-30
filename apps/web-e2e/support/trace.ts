export const TRACE_ID = '0e2e0000000000000000000000000001'
export const ROOT_SPAN_ID = 'e2e-test-span'

export const FAILING_REQUEST = {
  name: 'POST /v1/orders',
  status: 422,
  message: 'apiRequestContext.post: 422 Unprocessable Entity',
}

type TraceSpan = {
  spanId: string
  parentSpanId: string
  name: string
  kind: 'step' | 'http' | 'browser' | 'other'
  status: 'ok' | 'error'
  startedAt: string
  durationMs: number
  attributes?: Record<string, string | number>
  error?: { type: string; message: string }
}

export const regressionSpans = (testStartedAt: Date): TraceSpan[] => {
  const at = (offsetMs: number) => new Date(testStartedAt.getTime() + offsetMs).toISOString()
  return [
    {
      spanId: 'e2e-before-hooks',
      parentSpanId: ROOT_SPAN_ID,
      name: 'Before Hooks',
      kind: 'other',
      status: 'ok',
      startedAt: at(0),
      durationMs: 110,
    },
    {
      spanId: 'e2e-fixture-request',
      parentSpanId: 'e2e-before-hooks',
      name: 'fixture: request',
      kind: 'other',
      status: 'ok',
      startedAt: at(5),
      durationMs: 90,
    },
    {
      spanId: 'e2e-create-order',
      parentSpanId: ROOT_SPAN_ID,
      name: 'create an order for the saved cart',
      kind: 'step',
      status: 'error',
      startedAt: at(120),
      durationMs: 640,
    },
    {
      spanId: 'e2e-post-orders',
      parentSpanId: 'e2e-create-order',
      name: FAILING_REQUEST.name,
      kind: 'http',
      status: 'error',
      startedAt: at(140),
      durationMs: 580,
      attributes: {
        'http.method': 'POST',
        'http.url': 'https://shop.example.test/v1/orders',
        'http.status_code': FAILING_REQUEST.status,
      },
      error: { type: 'Error', message: FAILING_REQUEST.message },
    },
    {
      spanId: 'e2e-after-hooks',
      parentSpanId: ROOT_SPAN_ID,
      name: 'After Hooks',
      kind: 'other',
      status: 'ok',
      startedAt: at(770),
      durationMs: 40,
    },
  ]
}
