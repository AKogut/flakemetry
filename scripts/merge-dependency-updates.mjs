import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { mergeRoutineUpdates, summary } from './dependency-updates.mjs'

const run = promisify(execFile)
const repository = process.env.GITHUB_REPOSITORY
const dryRun = process.argv.includes('--dry-run')

if (!repository) {
  process.stderr.write('Set GITHUB_REPOSITORY to owner/name.\n')
  process.exit(1)
}

const gh = async (path, ...options) => {
  try {
    const { stdout } = await run('gh', ['api', `repos/${repository}/${path}`, ...options], {
      maxBuffer: 64 * 1024 * 1024,
    })
    return stdout
  } catch (error) {
    throw new Error(error.stderr?.trim() || error.message, { cause: error })
  }
}

const pages = async (path) => JSON.parse(await gh(path, '--paginate', '--slurp')).flat()

const github = {
  openPulls: () => pages('pulls?state=open&base=main&sort=created&direction=asc&per_page=100'),
  commits: ({ number }) => pages(`pulls/${number}/commits?per_page=100`),
  files: ({ number }) => pages(`pulls/${number}/files?per_page=100`),
  checkRuns: async ({ head }) =>
    (await pages(`commits/${head.sha}/check-runs?per_page=100`)).flatMap((page) => page.check_runs),
  squashMerge: ({ number, head }) =>
    gh(`pulls/${number}/merge`, '-X', 'PUT', '-f', 'merge_method=squash', '-f', `sha=${head.sha}`),
  dispatchOnMain: (workflow) =>
    gh(`actions/workflows/${workflow}/dispatches`, '-X', 'POST', '-f', 'ref=main'),
}

const result = await mergeRoutineUpdates({ github, dryRun })
process.stdout.write(summary(result))
if (result.dispatched.some(({ error }) => error)) process.exitCode = 1
