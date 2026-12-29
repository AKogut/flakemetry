import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

import { describeFailure, describeRefusal, speakerFor } from '../shared/answers.mjs'

const endpoint = (process.env.FLAKEMETRY_ENDPOINT || '').replace(/\/+$/, '')
const token = process.env.FLAKEMETRY_TOKEN || ''
const file = process.env.FLAKEMETRY_RESULTS_FILE || 'flakemetry-results.json'
const failOnError = /^(1|true)$/i.test(process.env.FLAKEMETRY_FAIL_ON_ERROR || '')

const MAX_ARTIFACTS_PER_REQUEST = 200
const MAX_ARTIFACT_MB = 50
const BYTES_PER_MB = 1024 * 1024
const ANSWER_MS = 30_000
const MS_PER_MB = 1_000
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

const say = speakerFor('flakemetry')

const timeToSend = (body) =>
  AbortSignal.timeout(ANSWER_MS + Math.floor(Buffer.byteLength(body) / BYTES_PER_MB) * MS_PER_MB)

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
  finish(false, `failed — could not parse ${file}: ${describeFailure(error)}`)
}

if (!batch || typeof batch.idempotencyKey !== 'string')
  finish(false, `failed — ${file} is not a Flakemetry results file`)

const RUNNER_FOLDERS = ['.playwright', '.vitest', '.vitest-attachments']

const isHidden = (segments) =>
  segments.at(-1).startsWith('.') ||
  segments.some((segment) => segment.startsWith('.') && !RUNNER_FOLDERS.includes(segment))

const readArtifact = (root, path) => {
  try {
    const real = realpathSync(resolve(root, path))
    const inside = relative(realpathSync(process.cwd()), real)
    const segments = inside.toLowerCase().split(sep)
    if (isAbsolute(inside) || segments[0] === '..' || isHidden(segments)) return null
    const body = readFileSync(real)
    return body.byteLength > MAX_ARTIFACT_MB * BYTES_PER_MB ? null : body
  } catch {
    return null
  }
}

const MAX_ARTIFACT_NAME_LENGTH = 1024
const MAX_OBJECT_NAME_LENGTH = 120
const UNNAMED_OBJECT = 'artifact'

const keepSafeCharacters = (name) =>
  name
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|(?<![-.])[-.]+$/g, '')

const objectNameOf = (name) =>
  keepSafeCharacters(name).slice(0, MAX_OBJECT_NAME_LENGTH) || UNNAMED_OBJECT

const numberedName = (name, copy) => {
  const whole = name.trimEnd()
  const extension = /\.[a-zA-Z0-9]{1,16}$/.exec(whole)?.[0] ?? ''
  const ending = `-${copy}${extension}`
  const stem = keepSafeCharacters(whole.slice(0, whole.length - extension.length))
  const room = MAX_OBJECT_NAME_LENGTH - ending.length
  return objectNameOf(`${stem.slice(0, room) || UNNAMED_OBJECT}${ending}`)
}

const distinctNames = (names) => {
  const taken = new Set(names.map(objectNameOf))
  const copies = new Map()
  return names.map((name) => {
    const wanted = objectNameOf(name)
    let copy = copies.get(wanted) ?? 0
    let asked = name
    if (copy > 0) {
      do {
        copy += 1
        asked = numberedName(name, copy)
      } while (taken.has(asked))
      taken.add(asked)
    }
    copies.set(wanted, Math.max(copy, 1))
    return asked
  })
}

const withinLimit = (name) => (name.length > MAX_ARTIFACT_NAME_LENGTH ? objectNameOf(name) : name)

const refused = { count: 0, reason: '' }

const sendChunk = async (artifacts) => {
  const presign = await fetch(`${endpoint}/v1/artifacts/presign`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      idempotencyKey: batch.idempotencyKey,
      artifacts: artifacts.map(({ executionIndex, askedName, ref, body }) => ({
        executionIndex,
        name: askedName,
        contentType: ref.contentType,
        sizeBytes: body.byteLength,
      })),
    }),
    signal: AbortSignal.timeout(ANSWER_MS),
  })
  if (!presign.ok) throw new Error(`presign failed with status ${await describeRefusal(presign)}`)

  let sent = 0
  for (const item of (await presign.json()).items) {
    const artifact = artifacts.find(
      ({ executionIndex, askedName }) =>
        executionIndex === item.executionIndex && askedName === item.name,
    )
    if (!artifact) continue
    const put = await fetch(item.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': artifact.ref.contentType },
      body: artifact.body,
      signal: timeToSend(artifact.body),
    })
    if (!put.ok) {
      if (refused.count === 0) refused.reason = await describeRefusal(put)
      refused.count += 1
      continue
    }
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
    const refs = execution.artifacts ?? []
    const askedNames = distinctNames(refs.map((ref) => ref.name)).map(withinLimit)
    for (const [position, ref] of refs.entries()) {
      const contentType = ref.contentType.split(';')[0].trim().toLowerCase()
      if (ref.key || !ARTIFACT_CONTENT_TYPES.includes(contentType)) continue
      wanted += 1
      const body = readArtifact(root, ref.path)
      if (!body) continue
      chunk.push({ executionIndex, askedName: askedNames[position], ref, body })
      if (chunk.length < MAX_ARTIFACTS_PER_REQUEST) continue
      sent += await sendChunk(chunk)
      chunk = []
    }
  }
  if (chunk.length > 0) sent += await sendChunk(chunk)

  if (sent > 0) say(`uploaded ${sent} artifact(s)`)
  if (refused.count > 0)
    say(`${refused.count} artifact(s) refused by the storage, which answered ${refused.reason}`)
  const unread = wanted - sent - refused.count
  if (unread > 0)
    say(
      `${unread} artifact(s) not sent, missing, hidden, outside the workspace or over ${MAX_ARTIFACT_MB} MB`,
    )
}

try {
  await sendArtifacts()
} catch (error) {
  say(`artifact upload skipped (${describeFailure(error)})`)
}

try {
  const results = JSON.stringify(batch)
  const response = await fetch(`${endpoint}/v1/ingest`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': batch.idempotencyKey,
    },
    body: results,
    signal: timeToSend(results),
  })
  if (!response.ok) finish(false, `failed — ingestion returned ${await describeRefusal(response)}`)
  const ack = await response.json().catch(() => null)
  if (!ack?.receiptId)
    finish(false, 'failed — the answer did not come from Flakemetry, check the endpoint')
  if (ack.deduplicated)
    finish(true, `already received, nothing new stored (receipt ${ack.receiptId})`)
  const accepted = ack.acceptedExecutions ?? batch.executions?.length ?? 0
  finish(true, `uploaded ${accepted} execution(s) (receipt ${ack.receiptId})`)
} catch (error) {
  finish(false, `failed — ${describeFailure(error)}`)
}
