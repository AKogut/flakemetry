import { KNOWN_ISSUE_MODEL } from '@flakemetry/contracts'
import { shownFailures } from '@flakemetry/queries'

export const ANALYSES_SHOWN = 6
const CAUSE_LENGTH = 160
const LONGEST_SENTENCE = 240
const ENDS_WITH_ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs)\.\s*$/i

const sentencesOf = (text) => {
  const sentences = []
  for (const { segment } of new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text)) {
    const last = sentences.length - 1
    if (last >= 0 && ENDS_WITH_ABBREVIATION.test(sentences[last])) sentences[last] += segment
    else sentences.push(segment)
  }
  return sentences
}

export const shortCause = (cause) => {
  const [first = '', ...rest] = sentencesOf(cause.replace(/\s+/g, ' ').trim())
  let short = first
  for (const sentence of rest) {
    if ((short + sentence).trimEnd().length > CAUSE_LENGTH) break
    short += sentence
  }
  short = short.trimEnd()
  if (short.length <= LONGEST_SENTENCE) return short
  const cut = short.slice(0, LONGEST_SENTENCE)
  return `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,;:(]+$/, '')}…`
}

const errorOf = (message) =>
  (sentencesOf((message ?? '').replace(/\s+/g, ' ').trim())[0] ?? '').trimEnd()

export const oneRowPerEvent = (analysed) => {
  const events = new Map()
  for (const entry of analysed) {
    const event = `${entry.runId} ${entry.error}`
    if (!events.has(event)) events.set(event, entry)
  }
  const runs = new Set()
  const first = []
  const rest = []
  for (const entry of events.values()) {
    ;(runs.has(entry.runId) ? rest : first).push(entry)
    runs.add(entry.runId)
  }
  return [...first, ...rest]
}

const withRunAndError = async (prisma, failures) => {
  const executions = await prisma.testExecution.findMany({
    where: { id: { in: failures.map((failure) => failure.executionId) } },
    select: { id: true, runId: true, errorMessage: true },
  })
  const byId = new Map(executions.map((execution) => [execution.id, execution]))
  return failures.map((failure) => {
    const { runId, errorMessage } = byId.get(failure.executionId)
    return { ...failure, runId, error: errorOf(errorMessage) }
  })
}

export const analysedFailuresOf = async (prisma, projects) => {
  const analysed = []
  for (const project of projects) {
    const shown = (await shownFailures(prisma, project.projectId)).filter(
      (failure) => failure.errorSignatureId,
    )
    const failures = await withRunAndError(prisma, shown)
    const reports = await prisma.rcaReport.findMany({
      where: {
        projectId: project.projectId,
        signatureId: { in: [...new Set(failures.map((failure) => failure.errorSignatureId))] },
        llmModel: { not: KNOWN_ISSUE_MODEL },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        signatureId: true,
        executionId: true,
        likelyCause: true,
        confidence: true,
        llmModel: true,
      },
    })

    const seen = new Set()
    for (const report of reports) {
      if (seen.has(report.signatureId)) continue
      seen.add(report.signatureId)
      const alike = failures.filter((failure) => failure.errorSignatureId === report.signatureId)
      const writtenFor =
        alike.find((failure) => failure.executionId === report.executionId) ?? alike[0]
      const sameEvent = (failure) =>
        failure.runId === writtenFor.runId && failure.error === writtenFor.error
      const test = await prisma.testIdentity.findUniqueOrThrow({
        where: { id: writtenFor.testIdentityId },
        select: { id: true, title: true, fingerprint: true },
      })
      analysed.push({
        project,
        test,
        runId: writtenFor.runId,
        error: writtenFor.error,
        tests: failures.filter(sameEvent).length,
        alike: alike.filter(sameEvent).length,
        likelyCause: report.likelyCause,
        confidence: report.confidence,
        model: report.llmModel,
      })
    }
  }
  return analysed.sort(
    (a, b) => b.tests - a.tests || b.alike - a.alike || a.test.title.localeCompare(b.test.title),
  )
}
