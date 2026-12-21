import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

import { describeFailure, describeRefusal, shortLine } from './answers.mjs'

const ANSWER_MS = 30_000
const PAUSE_MS = 3_000

const endpoint = (process.env.FLAKEMETRY_ENDPOINT || '').replace(/\/+$/, '')
const token = process.env.FLAKEMETRY_TOKEN || ''
const retries = Math.max(1, Number(process.env.FLAKEMETRY_RETRIES || '10') || 10)

export const isConfigured = Boolean(endpoint && token)

export const readEvent = () => {
  const path = process.env.GITHUB_EVENT_PATH
  if (!path) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8')) ?? {}
  } catch {
    return {}
  }
}

export const prNumberOf = (event) => event.pull_request?.number ?? event.number

export const commitsOf = (event) => {
  const headSha = event.pull_request?.head?.sha || ''
  const workflowSha = process.env.GITHUB_SHA || ''
  const candidates = process.env.FLAKEMETRY_COMMIT_SHA
    ? [process.env.FLAKEMETRY_COMMIT_SHA]
    : process.env.GITHUB_EVENT_NAME === 'pull_request'
      ? [workflowSha, headSha]
      : [headSha || workflowSha]
  return [...new Set(candidates.filter(Boolean))]
}

const ask = async (path, query) => {
  let response
  try {
    response = await fetch(`${endpoint}${path}?${new URLSearchParams(query)}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(ANSWER_MS),
    })
    if (response.ok) return { body: await response.json() }
  } catch (error) {
    return { problem: `the request to Flakemetry failed: ${describeFailure(error)}` }
  }
  return {
    problem: `Flakemetry answered ${await describeRefusal(response)}`,
    isFinal: response.status < 500 && ![408, 429].includes(response.status),
  }
}

const askForCommit = async (path, query, progressOf, attemptsToFind) => {
  let run = null
  let answer
  for (let attempt = 1; ; attempt += 1) {
    answer = await ask(path, query)
    if (answer.body?.found) run = answer.body
    const isWorthAsking = !answer.isFinal && (!run || progressOf(run)?.waiting === true)
    if (!isWorthAsking || attempt >= (run ? retries : attemptsToFind)) break
    await sleep(PAUSE_MS)
  }
  return { run, ...answer }
}

export const findRun = async ({ path, query, commits, progressOf }) => {
  const [commitSha, fallbackSha] = commits
  let answer = await askForCommit(path, { ...query, commitSha }, progressOf, retries)
  let waitsFor = answer.body?.progress?.reason
  if (!answer.run && !answer.isFinal && fallbackSha) {
    answer = await askForCommit(path, { ...query, commitSha: fallbackSha }, progressOf, 1)
    waitsFor = answer.body?.progress?.reason ?? waitsFor
  }
  if (answer.run) return { run: answer.run }
  if (answer.problem) return { run: null, reason: answer.problem }
  const queue = waitsFor ? `, ${shortLine(waitsFor)}` : ''
  return { run: null, reason: `no processed run found for ${commitSha.slice(0, 7)} yet${queue}` }
}
