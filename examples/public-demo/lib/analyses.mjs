import { KNOWN_ISSUE_MODEL } from '@flakemetry/contracts'
import { shownFailures } from '@flakemetry/queries'

export const ANALYSES_SHOWN = 6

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
