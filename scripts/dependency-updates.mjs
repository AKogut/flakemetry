const DEPENDABOT = 'dependabot[bot]'
const ROUTINE_UPDATES = new Set(['version-update:semver-minor', 'version-update:semver-patch'])
const PASSED = new Set(['success', 'neutral', 'skipped'])
const WORKFLOW_PATHS = ['.github/workflows/', '.github/actions/']
const IMAGE_DIGEST = /sha256:[0-9a-f]{64}/g

export const WORKFLOWS_MAIN_NEEDS = [
  'ci.yml',
  'images.yml',
  'stack.yml',
  'reporters.yml',
  'dashboard.yml',
  'backup.yml',
]

const list = (values) => [...new Set(values)].join(', ')

export const updatedDependencies = (message) => {
  const metadata = message.split(/^updated-dependencies:$/m)
  if (metadata.length === 1) return []
  return metadata
    .at(-1)
    .split(/^\.\.\.$/m)[0]
    .split(/^- /m)
    .slice(1)
    .map((entry) => {
      const field = (name) =>
        entry.match(new RegExp(`^\\s*${name}: (.+)$`, 'm'))?.[1].replace(/^(["'])(.*)\1$/, '$2')
      return { name: field('dependency-name'), updateType: field('update-type') }
    })
}

const changedLines = (patch, sign) =>
  patch
    .split('\n')
    .filter((line) => line.startsWith(sign))
    .map((line) => line.slice(1).replace(IMAGE_DIGEST, 'sha256:digest'))
    .join('\n')

const changesOnlyDigests = (files) =>
  files.length > 0 &&
  files.every(({ patch, status }) => {
    if (status !== 'modified' || !patch) return false
    return changedLines(patch, '-') === changedLines(patch, '+')
  })

const updateRefusals = (commits, files) => {
  const dependencies = commits.flatMap(({ commit }) => updatedDependencies(commit.message))
  if (dependencies.length === 0) return ['Dependabot recorded no update metadata']

  const untyped = dependencies.filter(({ updateType }) => !updateType)
  const beyondRoutine = dependencies.filter(
    ({ updateType }) => updateType && !ROUTINE_UPDATES.has(updateType),
  )
  return [
    ...beyondRoutine.map(
      ({ name, updateType }) => `${updateType.split(/[:-]/).at(-1)} update of ${name}`,
    ),
    ...(untyped.length > 0 && !changesOnlyDigests(files)
      ? [`Dependabot gave no update type for ${list(untyped.map(({ name }) => name))}`]
      : []),
  ]
}

const commitRefusals = (commits) => {
  const others = commits.filter(({ author }) => author?.login !== DEPENDABOT)
  const unsigned = commits.filter(
    ({ author, commit }) => author?.login === DEPENDABOT && !commit.verification?.verified,
  )
  return [
    ...(others.length > 0
      ? [
          `it has commits by ${list(others.map(({ author, commit }) => author?.login ?? commit.author.name))}`,
        ]
      : []),
    ...(unsigned.length > 0
      ? [`GitHub has not verified ${list(unsigned.map(({ sha }) => sha.slice(0, 7)))}`]
      : []),
  ]
}

const checkRefusals = (checkRuns) => {
  if (checkRuns.length === 0) return ['no check has run on its head commit']
  const unfinished = checkRuns.filter(({ status }) => status !== 'completed')
  const failed = checkRuns.filter(
    ({ status, conclusion }) => status === 'completed' && !PASSED.has(conclusion),
  )
  return [
    ...(failed.length > 0 ? [`not green: ${list(failed.map(({ name }) => name))}`] : []),
    ...(unfinished.length > 0
      ? [`still running: ${list(unfinished.map(({ name }) => name))}`]
      : []),
  ]
}

const workflowRefusals = (files) => {
  const touched = files
    .flatMap(({ filename, previous_filename: previous }) => [filename, previous ?? filename])
    .filter((path) => WORKFLOW_PATHS.some((prefix) => path.startsWith(prefix)))
  return touched.length > 0 ? [`it changes ${list(touched)}`] : []
}

export const refusals = ({ pull, commits, files, checkRuns }) => [
  ...(pull.draft ? ['it is a draft'] : []),
  ...commitRefusals(commits),
  ...updateRefusals(commits, files),
  ...workflowRefusals(files),
  ...checkRefusals(checkRuns),
]

const merge = async (github, pull) => {
  try {
    await github.squashMerge(pull)
    return { pull, merged: true, reasons: [] }
  } catch (error) {
    return { pull, merged: false, reasons: [`GitHub refused the merge: ${error.message}`] }
  }
}

const dispatch = async (github, workflow) => {
  try {
    await github.dispatchOnMain(workflow)
    return { workflow }
  } catch (error) {
    return { workflow, error: error.message }
  }
}

export const mergeRoutineUpdates = async ({ github, dryRun }) => {
  const pulls = (await github.openPulls()).filter(({ user }) => user.login === DEPENDABOT)

  const judged = []
  for (const pull of pulls) {
    const [commits, files, checkRuns] = await Promise.all([
      github.commits(pull),
      github.files(pull),
      github.checkRuns(pull),
    ])
    judged.push({ pull, reasons: refusals({ pull, commits, files, checkRuns }) })
  }

  const outcomes = []
  for (const { pull, reasons } of judged) {
    if (reasons.length > 0 || dryRun) outcomes.push({ pull, merged: false, reasons })
    else outcomes.push(await merge(github, pull))
  }

  const dispatched = []
  if (outcomes.some(({ merged }) => merged)) {
    for (const workflow of WORKFLOWS_MAIN_NEEDS) dispatched.push(await dispatch(github, workflow))
  }

  return { dryRun, outcomes, dispatched }
}

const verdict = ({ merged, reasons }) => {
  if (merged) return 'merged'
  return reasons.length > 0 ? 'left' : 'would merge'
}

const cell = (text) => text.replaceAll(/[\\|]/g, '\\$&').replaceAll(/\s+/g, ' ')

export const summary = ({ dryRun, outcomes, dispatched }) => {
  const lines = [`### Dependency updates${dryRun ? ' (dry run, nothing is merged)' : ''}`, '']
  if (outcomes.length === 0) lines.push('Dependabot has no open pull request.')
  else {
    lines.push('| Pull request | Verdict | Why |', '| --- | --- | --- |')
    for (const outcome of outcomes) {
      const { number, title, html_url: url } = outcome.pull
      const why = outcome.reasons.join('; ') || 'a routine update with every check green'
      lines.push(`| [#${number}](${url}) ${cell(title)} | ${verdict(outcome)} | ${cell(why)} |`)
    }
  }
  if (dispatched.length > 0) {
    lines.push(
      '',
      'A merge made with the workflow token starts nothing on `main`, so this run did:',
    )
    lines.push('')
    for (const { workflow, error } of dispatched) {
      lines.push(`- \`${workflow}\`${error ? `, which did not start: ${cell(error)}` : ''}`)
    }
  }
  return `${lines.join('\n')}\n`
}
