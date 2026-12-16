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

export const analysedFailuresOf = async (prisma, projects) => {
  const analysed = []
  for (const project of projects) {
    const bySignature = new Map()
    for (const failure of await shownFailures(prisma, project.projectId)) {
      if (!failure.errorSignatureId) continue
      const same = bySignature.get(failure.errorSignatureId) ?? []
      bySignature.set(failure.errorSignatureId, [...same, failure])
    }

    const reports = await prisma.rcaReport.findMany({
      where: {
        projectId: project.projectId,
        signatureId: { in: [...bySignature.keys()] },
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
    for (const report of reports) {
      const failures = bySignature.get(report.signatureId)
      if (!failures) continue
      bySignature.delete(report.signatureId)
      const writtenFor =
        failures.find((failure) => failure.executionId === report.executionId) ?? failures[0]
      const test = await prisma.testIdentity.findUniqueOrThrow({
        where: { id: writtenFor.testIdentityId },
        select: { id: true, title: true, fingerprint: true },
      })
      analysed.push({
        project,
        test,
        tests: failures.length,
        likelyCause: report.likelyCause,
        confidence: report.confidence,
        model: report.llmModel,
      })
    }
  }
  return analysed.sort((a, b) => b.tests - a.tests || a.test.title.localeCompare(b.test.title))
}
