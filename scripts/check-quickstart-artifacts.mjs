import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

const API = process.env.API_URL ?? 'http://localhost:4000'
const WEB = process.env.WEB_URL ?? 'http://localhost:3000'
const CONTRACT_VERSION = '0.1.0'

const sql = (statement) =>
  execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'flakemetry',
      '-d',
      'flakemetry',
      '-qtAc',
      statement,
    ],
    { encoding: 'utf8' },
  ).trim()

const fail = (message) => {
  console.error(`::error::${message}`)
  process.exit(1)
}

const ownerOf = (orgId) => {
  const userId = randomUUID()
  const session = randomBytes(32).toString('hex')
  sql(
    `insert into "user" (id, name, email) values ('${userId}', 'Quickstart check', '${userId}@example.test')`,
  )
  sql(
    `insert into membership (id, user_id, org_id, role) values (gen_random_uuid(), '${userId}', '${orgId}', 'owner')`,
  )
  sql(
    `insert into session (id, session_token, user_id, expires) values (gen_random_uuid(), '${session}', '${userId}', now() + interval '1 hour')`,
  )
  return session
}

const orgId = sql('select id from org limit 1')
const projectId = sql(
  `insert into project (id, org_id, name, slug) values (gen_random_uuid(), '${orgId}', 'Quickstart artifacts', 'quickstart-${randomUUID()}') returning id`,
)
const token = `fmk_${randomBytes(24).toString('hex')}`
const tokenHash = createHash('sha256').update(token).digest('hex')
sql(
  `insert into ingest_token (id, org_id, project_id, name, token_hash, scopes) values (gen_random_uuid(), '${orgId}', '${projectId}', 'check', '${tokenHash}', '{ingest}')`,
)
const cookie = `authjs.session-token=${ownerOf(orgId)}`

const post = async (path, body) => {
  const response = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) fail(`${path} answered ${response.status}: ${await response.text()}`)
  return response.json()
}

const page = async (path) => {
  const response = await fetch(`${WEB}${path}`, { headers: { cookie }, redirect: 'manual' })
  if (response.status !== 200) fail(`${path} answered ${response.status}`)
  return (await response.text()).replaceAll('<!-- -->', '').replaceAll('&amp;', '&')
}

const content = `quickstart ${randomUUID()}`
const idempotencyKey = `quickstart-${randomUUID()}`
const artifact = { name: 'note.txt', contentType: 'text/plain', sizeBytes: content.length }
const { items } = await post('/v1/artifacts/presign', {
  idempotencyKey,
  artifacts: [{ executionIndex: 0, ...artifact }],
})
const [{ key, uploadUrl }] = items

const upload = await fetch(uploadUrl, {
  method: 'PUT',
  headers: { 'content-type': artifact.contentType },
  body: content,
}).catch((error) =>
  fail(`the upload URL ${new URL(uploadUrl).origin} cannot be reached: ${error.cause ?? error}`),
)
if (!upload.ok)
  fail(`the object store answered ${upload.status} to the upload: ${await upload.text()}`)
console.log(`uploaded through ${new URL(uploadUrl).origin}`)

const startedAt = new Date().toISOString()
await post('/v1/ingest', {
  contractVersion: CONTRACT_VERSION,
  idempotencyKey,
  resource: { commitSha: 'abc1234', branch: 'main', ciProvider: 'local', trigger: 'manual' },
  run: { status: 'passed', startedAt },
  executions: [
    {
      filePath: 'quickstart.spec.ts',
      suite: 'quickstart',
      title: 'keeps its artifact',
      status: 'pass',
      startedAt,
      durationMs: 5,
      artifacts: [{ ...artifact, path: artifact.name, key }],
    },
  ],
})

let execution = ''
for (let attempt = 0; attempt < 60 && !execution; attempt += 1) {
  execution = sql(
    `select test_identity_id || '/executions/' || id from test_execution where project_id = '${projectId}' limit 1`,
  )
  if (!execution) await sleep(1000)
}
if (!execution) fail('the worker never processed the run')

const trace = await page(`/projects/${projectId}/tests/${execution}`)
const downloadUrl = trace.match(/href="(http[^"]+note\.txt\?[^"]+)"/)?.[1]
if (!downloadUrl) fail('the execution page has no link to its artifact')
const download = await fetch(downloadUrl).catch((error) =>
  fail(
    `the download URL ${new URL(downloadUrl).origin} cannot be reached: ${error.cause ?? error}`,
  ),
)
if ((await download.text()) !== content)
  fail(`the download answered ${download.status} with other content`)
console.log(`downloaded through ${new URL(downloadUrl).origin}`)

const data = await page(`/projects/${projectId}/settings/data`)
const text = data.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
if (!text.includes('1 objects'))
  fail(`the Data page does not see the stored artifact: ${text.match(/Artifacts .{0,80}/)?.[0]}`)
if (text.includes('kept forever'))
  fail('the Data page says data is kept forever while the worker prunes it')
console.log('the Data page counts the artifact and names the retention')
