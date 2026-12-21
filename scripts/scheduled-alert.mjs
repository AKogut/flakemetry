import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'

const BOT = 'github-actions[bot]'
const LABELS = ['type:bug', 'area:ci']
const JOBS_SHOWN = 10
const ENDINGS = new Map([
  ['failure', 'failed'],
  ['timed_out', 'timed out'],
  ['startup_failure', 'could not start'],
  ['action_required', 'needs an approval'],
  ['cancelled', 'was cancelled. No newer run replaced it, so it may have run out of time'],
])

const code = (text) => `\`${text.replaceAll('`', "'").replaceAll(/\s+/g, ' ')}\``

const marker = (workflow) => `<!-- scheduled-run-alert: ${workflow} -->`

const opening = ({ name, run_started_at: started }) =>
  `The scheduled run of ${code(name)} that started on ${started.slice(0, 10)} at ${started.slice(11, 16)} UTC`

const link = ({ run_number: number, html_url: url }) => `[number ${number}](${url})`

const endedBadly = ({ conclusion }) => ENDINGS.has(conclusion)

const jobsToName = (jobs) => {
  const bad = jobs.filter(endedBadly)
  const failed = bad.filter(({ conclusion }) => conclusion !== 'cancelled')
  return failed.length > 0 ? failed : bad
}

const jobLine = ({ name, html_url: url, steps }) => {
  const step = steps?.find(endedBadly)
  return `- Job: [${code(name)}](${url})${step ? `, step ${code(step.name)}` : ''}`
}

export const failureReport = (run, jobs) => {
  const named = jobsToName(jobs)
  const more = named.length - JOBS_SHOWN
  return [
    `${opening(run)} ${ENDINGS.get(run.conclusion)}.`,
    '',
    `- Run: ${link(run)}`,
    `- Commit: ${run.head_sha}`,
    ...named.slice(0, JOBS_SHOWN).map(jobLine),
    ...(more > 0 ? [`- And ${more} more`] : []),
    ...(named.length === 0 ? ['- Job: none recorded a failure'] : []),
  ].join('\n')
}

const issueBody = (run, report) =>
  [
    report,
    '',
    'The next scheduled run that fails adds a comment here. The first one that succeeds closes this issue.',
    '',
    marker(run.name),
  ].join('\n')

const openAlerts = async (github, { name }) =>
  (await github.openBotIssues()).filter(
    ({ user, body, pull_request: pull }) =>
      !pull && user?.login === BOT && body?.split(/\r?\n/).includes(marker(name)),
  )

const wasReplaced = async (github, run) =>
  (await github.runsCreatedDuring(run)).some(
    ({ run_number: number, event }) => number > run.run_number && event !== 'pull_request',
  )

const nothing = (reason) => ({ action: 'nothing', reason })

const planRecovery = async (github, run) => {
  const newest = await github.newestScheduledRun(run)
  if (newest?.run_number > run.run_number) return nothing('a newer scheduled run decides')
  const issues = await openAlerts(github, run)
  if (issues.length === 0) return nothing('it succeeded, and no issue about it is open')
  return {
    action: 'close',
    issues,
    body: `${opening(run)} succeeded: ${link(run)}. This closes the issue.`,
  }
}

export const planAlert = async (github, id) => {
  const run = await github.run(id)
  if (run.event !== 'schedule') return nothing(`it was started by ${run.event}, not by a schedule`)
  if (run.conclusion === 'success') return planRecovery(github, run)
  if (!endedBadly(run)) return nothing(`it ended as ${run.conclusion}`)
  if (run.run_attempt > 1) return nothing('a person started it again and sees how it ends')
  if (run.conclusion === 'cancelled' && (await wasReplaced(github, run))) {
    return nothing('a newer run replaced it')
  }

  const [jobs, issues] = await Promise.all([github.jobs(run), openAlerts(github, run)])
  const report = failureReport(run, jobs)
  if (issues.length > 0) return { action: 'comment', issues: issues.slice(0, 1), body: report }
  return {
    action: 'open',
    title: `Scheduled run failed: ${run.name}`,
    body: issueBody(run, report),
  }
}

export const carryOut = async (github, { action, title, issues = [], body }) => {
  if (action === 'open') await github.openIssue({ title, body, labels: LABELS })
  for (const issue of issues) {
    await github.comment(issue, body)
    if (action === 'close') await github.close(issue)
  }
}

export const summary = ({ action, reason, title, issues = [], body }, dryRun) => {
  const heading = `### Scheduled run alert${dryRun ? ' (dry run, nothing is posted)' : ''}`
  if (action === 'nothing') return `${heading}\n\nNothing to post: ${reason}.\n`
  const numbers = issues.map(({ number }) => `#${number}`).join(', ')
  const what = {
    open: `New issue: ${title}`,
    comment: `Comment on ${numbers}`,
    close: `Comment on ${numbers}, then close`,
  }
  return `${heading}\n\n${what[action]}\n\n${body}\n`
}

const execute = promisify(execFile)

const githubApi = (repository) => {
  const gh = async (path, ...options) => {
    try {
      const { stdout } = await execute('gh', ['api', `repos/${repository}/${path}`, ...options], {
        maxBuffer: 64 * 1024 * 1024,
      })
      return stdout
    } catch (error) {
      throw new Error(error.stderr?.trim() || error.message, { cause: error })
    }
  }
  const read = async (path) => JSON.parse(await gh(path))
  const pages = async (path) => JSON.parse(await gh(path, '--paginate', '--slurp')).flat()
  const [owner] = repository.split('/')

  return {
    run: (id) => read(`actions/runs/${id}`),
    jobs: async ({ id }) =>
      (await pages(`actions/runs/${id}/jobs?per_page=100`)).flatMap((page) => page.jobs),
    newestScheduledRun: async ({ workflow_id: workflow }) =>
      (await read(`actions/workflows/${workflow}/runs?event=schedule&per_page=1`)).workflow_runs[0],
    runsCreatedDuring: async (run) => {
      const query = new URLSearchParams({
        branch: run.head_branch,
        created: `${run.created_at}..${run.updated_at}`,
        per_page: 100,
      })
      return (await read(`actions/workflows/${run.workflow_id}/runs?${query}`)).workflow_runs
    },
    openBotIssues: () => pages(`issues?state=open&creator=${encodeURIComponent(BOT)}&per_page=100`),
    openIssue: ({ title, body, labels }) =>
      gh(
        'issues',
        ...['-X', 'POST', '-f', `title=${title}`, '-f', `body=${body}`],
        ...['-f', `assignees[]=${owner}`],
        ...labels.flatMap((label) => ['-f', `labels[]=${label}`]),
      ),
    comment: ({ number }, body) =>
      gh(`issues/${number}/comments`, '-X', 'POST', '-f', `body=${body}`),
    close: ({ number }) =>
      gh(`issues/${number}`, '-X', 'PATCH', '-f', 'state=closed', '-f', 'state_reason=completed'),
  }
}

const main = async () => {
  const { values } = parseArgs({
    options: { run: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
  })
  const repository = process.env.GITHUB_REPOSITORY
  if (!repository || !/^\d+$/.test(values.run ?? '')) {
    process.stderr.write('Set GITHUB_REPOSITORY to owner/name and give --run the id of a run.\n')
    process.exitCode = 1
    return
  }
  const dryRun = values['dry-run']
  const github = githubApi(repository)
  const plan = await planAlert(github, values.run)
  if (!dryRun) await carryOut(github, plan)
  process.stdout.write(summary(plan, dryRun))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
