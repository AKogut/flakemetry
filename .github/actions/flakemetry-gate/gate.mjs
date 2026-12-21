import { appendFileSync } from 'node:fs'

import { inOneLine, shortLine, speakerFor } from '../shared/answers.mjs'
import { keepOneComment, setStatus } from '../shared/github.mjs'
import { commitsOf, findRun, isConfigured, prNumberOf, readEvent } from '../shared/run.mjs'

const MARKER = '<!-- flakemetry:pr-gate -->'
const STATUS_CONTEXT = 'flakemetry/gate'
const STATUS_DESCRIPTION_LIMIT = 140
const STRICTNESS = ['off', 'new', 'any']

const githubToken = process.env.GITHUB_TOKEN || ''
const strictness = process.env.FLAKEMETRY_STRICTNESS || 'new'
const failOnGate = (process.env.FLAKEMETRY_FAIL_ON_GATE || 'true') !== 'false'
const repo = process.env.GITHUB_REPOSITORY || ''

const note = speakerFor('flakemetry-gate')

const skip = (message) => {
  note(`skipped — ${message}`)
  process.exit(0)
}

const summary = (text) => {
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
    } catch {}
  }
}

const annotationText = (value) => inOneLine(value).replace(/::+/g, ':')

const emitCommand = (line) => process.stdout.write(`${line}\n`)

if (!STRICTNESS.includes(strictness)) {
  const mistake = `strictness must be off, new or any, not "${annotationText(strictness)}"`
  emitCommand(`::error title=Flakemetry — nothing was gated::${mistake}`)
  note(`refused — ${mistake}`)
  process.exit(failOnGate ? 1 : 0)
}

if (!isConfigured) skip('endpoint and token are required')

const event = readEvent()
const commits = commitsOf(event)
if (commits.length === 0) skip('no commit sha to gate')

const baseBranch = process.env.FLAKEMETRY_BASE_BRANCH || event.pull_request?.base?.ref || ''
if (!baseBranch) skip('no base branch to compare against')

const postComment = async (markdown, prNumber) => {
  if (!githubToken || !prNumber) return
  try {
    await keepOneComment({ marker: MARKER, markdown, prNumber })
  } catch (error) {
    note(`comment skipped — ${error.message}`)
  }
}

const postStatus = async (state, description) => {
  if (!githubToken || !repo) return
  try {
    await setStatus(event.pull_request?.head?.sha || commits[0], {
      state,
      context: STATUS_CONTEXT,
      description,
    })
  } catch (error) {
    note(`status skipped — ${error.message}`)
  }
}

const { run, reason } = await findRun({
  path: '/v1/runs/gate',
  query: { baseBranch, strictness },
  commits,
  progressOf: ({ gate }) => gate.progress,
})
if (!run) skip(reason)

const { gate } = run
const missing = gate.progress?.complete === false ? shortLine(gate.progress.reason) : null

const sparedNote =
  gate.verdict === 'block' && strictness === 'any' ? '' : ' — not blocking this build'

const annotate = () => {
  for (const test of gate.tests || []) {
    const where = `file=${annotationText(test.filePath)},line=1`
    const score = typeof test.score === 'number' ? ` (flaky score ${test.score.toFixed(2)})` : ''
    const title = annotationText(test.title)
    if (test.classification === 'new_failure') {
      emitCommand(
        `::error ${where},title=Flakemetry — new failure::${title} newly ${test.status === 'fail' ? 'failed' : 'flaked'} against ${baseBranch}${score}`,
      )
    } else if (test.quarantined) {
      emitCommand(
        `::notice ${where},title=Flakemetry — quarantined::${title} is quarantined${score}${sparedNote}`,
      )
    } else {
      emitCommand(
        `::warning ${where},title=Flakemetry — known flake::${title} is a known flake${score}${sparedNote}`,
      )
    }
  }
}

annotate()
const newFailures = gate.newFailures > 0 ? `${gate.newFailures} new failure(s)` : 'no new failures'
const counts = `${newFailures}, ${gate.knownFlakes} known flake(s)`
const description = missing ? `${counts}, incomplete: ${missing}` : counts

const stateOfGate = () => {
  if (gate.verdict === 'block') return 'failure'
  return gate.progress?.waiting === true ? 'pending' : 'success'
}

if (missing) {
  emitCommand(`::warning title=Flakemetry — incomplete gate::${annotationText(missing)}`)
}
await postComment(run.markdown, prNumberOf(event))
await postStatus(stateOfGate(), description.slice(0, STATUS_DESCRIPTION_LIMIT))
summary(run.markdown)

if (gate.verdict === 'block') {
  note(`blocked — ${description}`)
  if (failOnGate) process.exit(1)
  process.exit(0)
}

const outcomeOf = () => {
  if (gate.newFailures > 0) return 'report only'
  return missing ? 'no verdict yet' : 'passed'
}

note(`${outcomeOf()} — ${description}`)
