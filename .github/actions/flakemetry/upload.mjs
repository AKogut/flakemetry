import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'

const endpoint = (process.env.FLAKEMETRY_ENDPOINT || '').replace(/\/+$/, '')
const token = process.env.FLAKEMETRY_TOKEN || ''
const file = process.env.FLAKEMETRY_RESULTS_FILE || 'flakemetry-results.json'
const failOnError = /^(1|true)$/i.test(process.env.FLAKEMETRY_FAIL_ON_ERROR || '')

const MAX_ARTIFACTS_PER_REQUEST = 200
const MAX_ARTIFACT_MB = 50
const ARTIFACT_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'video/webm',
  'video/mp4',
  'application/zip',
  'application/json',
  'text/plain',
  'text/html',
]

const say = (message) => process.stdout.write(`flakemetry: ${message}\n`)

const finish = (ok, message) => {
  say(message)
  process.exit(!ok && failOnError ? 1 : 0)
}

if (!endpoint || !token) finish(false, 'skipped — endpoint and token are required')
if (!existsSync(file)) finish(false, `skipped — results file not found: ${file}`)

let batch
try {
  batch = JSON.parse(readFileSync(file, 'utf8'))
} catch (error) {
  finish(false, `failed — could not parse ${file}: ${error.message}`)
}

if (!batch || typeof batch.idempotencyKey !== 'string')
  finish(false, `failed — ${file} is not a Flakemetry results file`)

const readArtifact = (root, path) => {
  try {
    const real = realpathSync(resolve(root, path))
    const inside = relative(realpathSync(process.cwd()), real)
    const segments = inside.toLowerCase().split(sep)
    if (isAbsolute(inside) || segments[0] === '..' || segments.includes('.git')) return null
    if (basename(inside).startsWith('.')) return null
    const body = readFileSync(real)
    return body.byteLength > MAX_ARTIFACT_MB * 1024 * 1024 ? null : body
  } catch {
    return null
  }
}

const sendChunk = async (artifacts) => {
  const presign = await fetch(`${endpoint}/v1/artifacts/presign`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      idempotencyKey: batch.idempotencyKey,
      artifacts: artifacts.map(({ executionIndex, ref, body }) => ({
        executionIndex,
        name: ref.name,
        contentType: ref.contentType,
        sizeBytes: body.byteLength,
      })),
    }),
  })
  if (!presign.ok) throw new Error(`presign failed with status ${presign.status}`)

  let sent = 0
  for (const item of (await presign.json()).items) {
    const artifact = artifacts.find(
      ({ executionIndex, ref }) => executionIndex === item.executionIndex && ref.name === item.name,
    )
    if (!artifact) continue
    const put = await fetch(item.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': artifact.ref.contentType },
      body: artifact.body,
    })
    if (!put.ok) continue
    artifact.ref.key = item.key
    artifact.ref.sizeBytes = artifact.body.byteLength
    sent += 1
  }
  return sent
}

const sendArtifacts = async () => {
  const root = resolve(dirname(file), typeof batch.rootDir === 'string' ? batch.rootDir : '.')
  let wanted = 0
  let sent = 0
  let chunk = []
  for (const [executionIndex, execution] of (batch.executions ?? []).entries()) {
    for (const ref of execution.artifacts ?? []) {
      const contentType = ref.contentType.split(';')[0].trim().toLowerCase()
      if (ref.key || !ARTIFACT_CONTENT_TYPES.includes(contentType)) continue
      wanted += 1
      const body = readArtifact(root, ref.path)
      if (!body) continue
      chunk.push({ executionIndex, ref, body })
      if (chunk.length < MAX_ARTIFACTS_PER_REQUEST) continue
      sent += await sendChunk(chunk)
      chunk = []
    }
  }
  if (chunk.length > 0) sent += await sendChunk(chunk)

  if (sent > 0) say(`uploaded ${sent} artifact(s)`)
  if (wanted > sent)
    say(
      `${wanted - sent} artifact(s) not sent, missing, outside the workspace or over ${MAX_ARTIFACT_MB} MB`,
    )
}

try {
  await sendArtifacts()
} catch (error) {
  say(`artifact upload skipped (${error.message})`)
}

try {
  const response = await fetch(`${endpoint}/v1/ingest`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': batch.idempotencyKey,
    },
    body: JSON.stringify(batch),
  })
  if (!response.ok) finish(false, `failed — ingestion returned ${response.status}`)
  const ack = await response.json().catch(() => ({}))
  if (ack.deduplicated)
    finish(true, `already received, nothing new stored (receipt ${ack.receiptId ?? 'n/a'})`)
  const accepted = ack.acceptedExecutions ?? batch.executions?.length ?? 0
  finish(true, `uploaded ${accepted} execution(s) (receipt ${ack.receiptId ?? 'n/a'})`)
} catch (error) {
  finish(false, `failed — ${error.message}`)
}
