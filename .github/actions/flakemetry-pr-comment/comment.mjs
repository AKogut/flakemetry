import { describeFailure, shortLine, speakerFor } from '../shared/answers.mjs'
import { keepOneComment } from '../shared/github.mjs'
import { commitsOf, findRun, isConfigured, prNumberOf, readEvent } from '../shared/run.mjs'

const MARKER = '<!-- flakemetry:pr-comment -->'

const say = speakerFor('flakemetry')

const commentOnce = async () => {
  if (!isConfigured) return 'skipped — endpoint and token are required'
  if (!process.env.GITHUB_TOKEN) return 'skipped — a GitHub token is required to post the comment'

  const event = readEvent()
  const prNumber = prNumberOf(event)
  if (!prNumber) return 'skipped — not a pull request, nothing to comment on'

  const commits = commitsOf(event)
  if (commits.length === 0) return 'skipped — no commit sha to summarize'

  const { run, reason } = await findRun({
    path: '/v1/runs/summary',
    commits,
    progressOf: ({ summary }) => summary?.progress,
  })
  if (!run) return `skipped — ${reason}`

  const outcome = await keepOneComment({ marker: MARKER, markdown: run.markdown, prNumber })
  const progress = run.summary?.progress
  const incomplete =
    progress?.complete === false ? `, which is incomplete: ${shortLine(progress.reason)}` : ''
  return `${outcome} the sticky PR comment${incomplete}`
}

try {
  say(await commentOnce())
} catch (error) {
  say(`skipped — ${error.message}`)
}
process.exit(0)
