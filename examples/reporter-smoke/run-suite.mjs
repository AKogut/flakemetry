import { spawn } from 'node:child_process'

const HUNG_RUNNER_MS = 180_000
const CI_VARIABLES = /^(FLAKEMETRY_|GITHUB_|GITLAB_|CI_|CIRCLE|JENKINS_)/

const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !CI_VARIABLES.test(name)),
)

export const runSuite = (bin, args, env, cwd = import.meta.dirname) =>
  new Promise((resolve, reject) => {
    const startedAt = performance.now()
    const child = spawn(bin, args, {
      cwd,
      env: { ...cleanEnv, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: HUNG_RUNNER_MS,
    })
    let output = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => {
      output += chunk
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (exit) =>
      resolve({ exit, output, stderr, tookMs: performance.now() - startedAt }),
    )
  })
