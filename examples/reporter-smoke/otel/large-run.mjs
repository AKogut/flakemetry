import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const CASES = 400
const RUN_START = 1784196000000000000n
const MS = 1_000_000n

const at = (ms) => String(RUN_START + BigInt(ms) * MS)
const id = (n) => n.toString(16).padStart(16, '0')

export const largeRun = () => {
  const spans = []
  let next = 0x00f067aa0ba90000n
  const runId = id((next += 1n))
  spans.push({ spanId: runId, name: 'test.run', status: 'error', attributes: {} })

  let end = 0
  for (let index = 0; index < CASES; index += 1) {
    const start = 100 + index * 50
    const kind = index % 40
    const retry = kind === 8
    const number = retry ? index - 1 : index
    const status = kind === 7 ? 'fail' : retry ? 'flaky' : kind === 21 ? 'skip' : 'pass'
    const caseId = id((next += 1n))
    const params = index % 10 === 3 ? { locale: index % 20 === 3 ? 'uk' : 'en' } : undefined
    spans.push({
      spanId: caseId,
      parent: runId,
      name: 'test.case',
      start: at(start),
      end: at(start + 40),
      status: status === 'fail' ? 'error' : status === 'skip' ? 'unset' : 'ok',
      attributes: {
        'test.identity.fingerprint': `fp-${number}`,
        'test.suite': `checkout ${number % 16}`,
        'test.title': `case ${number}`,
        'test.file_path': `e2e/checkout/area-${number % 25}.spec.ts`,
        'test.status': status,
        'test.attempt': retry ? 2 : 1,
        'test.duration_ms': 40,
        ...(params ? { 'test.params': JSON.stringify(params) } : {}),
        ...(index % 50 === 11
          ? {
              'test.artifacts': JSON.stringify([
                { name: 'screenshot', contentType: 'image/png', path: `shots/${index}.png` },
              ]),
            }
          : {}),
      },
      ...(status === 'fail'
        ? {
            events: [
              {
                name: 'exception',
                time: at(start + 39),
                attributes: {
                  'exception.type': 'AssertionError',
                  'exception.message': `sentinel-otel-large: case ${index} expected 200, received 503`,
                  'exception.stacktrace': `at area-${number % 25}.spec.ts:${index}`,
                },
              },
            ],
          }
        : {}),
    })
    const stepId = id((next += 1n))
    spans.push({
      spanId: stepId,
      parent: caseId,
      name: 'test.step',
      start: at(start + 2),
      end: at(start + 20),
      status: 'ok',
      attributes: { 'flakemetry.span_kind': 'step', 'test.step.title': 'fill the form' },
    })
    spans.push({
      spanId: id((next += 1n)),
      parent: stepId,
      name: 'browser.click',
      start: at(start + 4),
      end: at(start + 9),
      status: 'ok',
      attributes: { 'flakemetry.span_kind': 'browser', selector: '#pay' },
    })
    spans.push({
      spanId: id((next += 1n)),
      parent: caseId,
      name: 'POST /api/orders',
      start: at(start + 22),
      end: at(start + 35),
      status: status === 'fail' ? 'error' : 'ok',
      attributes: {
        'http.request.method': 'POST',
        'http.response.status_code': status === 'fail' ? 503 : 201,
      },
    })
    end = start + 40
  }

  spans[0].start = at(0)
  spans[0].end = at(end + 10)

  return {
    resource: {
      'service.name': 'checkout-tests',
      'flakemetry.project': 'acme/checkout',
      'flakemetry.contract_version': '0.1.0',
      'flakemetry.idempotency_key': 'otel-smoke-large-9000123-1',
      'flakemetry.trigger': 'push',
      'ci.provider': 'github_actions',
      'ci.run_id': '9000123',
      'vcs.commit_sha': 'c0ffee2',
      'vcs.branch': 'main',
    },
    traceId: '0af7651916cd43dd8448eb211c80319c',
    spans,
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = process.argv[2]
  if (!target) {
    process.stderr.write('usage: node otel/large-run.mjs <file>\n')
    process.exit(2)
  }
  const run = largeRun()
  writeFileSync(target, `${JSON.stringify(run)}\n`)
  process.stdout.write(`wrote ${run.spans.length} spans to ${target}\n`)
}
