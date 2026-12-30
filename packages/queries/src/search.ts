import type { PrismaClient, RunStatus } from '@flakemetry/db'

import { variantOf } from './params'

export const SEARCH_TEXT_LIMIT = 200
const WORD_LIMIT = 6
const TEST_LIMIT = 8
const RUN_LIMIT = 5

export interface FoundTest {
  id: string
  title: string
  suite: string
  filePath: string
  variant: string | null
}

export interface FoundRun {
  id: string
  commitSha: string
  branch: string
  status: RunStatus
  startedAt: Date
}

export interface SearchResult {
  tests: FoundTest[]
  runs: FoundRun[]
}

const literally = (text: string): string => text.replace(/[\\%_]/g, '\\$&')

const has = (word: string) => ({ contains: literally(word), mode: 'insensitive' as const })

export const searchProject = async (
  prisma: PrismaClient,
  projectId: string,
  text: string,
): Promise<SearchResult> => {
  const words = text
    .slice(0, SEARCH_TEXT_LIMIT)
    .replaceAll('\0', '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, WORD_LIMIT)
  if (words.length === 0) return { tests: [], runs: [] }

  const [tests, runs] = await Promise.all([
    prisma.testIdentity.findMany({
      where: {
        projectId,
        AND: words.map((word) => ({
          OR: [{ title: has(word) }, { suite: has(word) }, { filePath: has(word) }],
        })),
      },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
      take: TEST_LIMIT,
      select: { id: true, title: true, suite: true, filePath: true, params: true },
    }),
    prisma.run.findMany({
      where: {
        projectId,
        AND: words.map((word) => ({
          OR: [{ commitSha: { startsWith: literally(word.toLowerCase()) } }, { branch: has(word) }],
        })),
      },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: RUN_LIMIT,
      select: { id: true, commitSha: true, branch: true, status: true, startedAt: true },
    }),
  ])

  return {
    tests: tests.map(({ params, ...test }) => ({ ...test, variant: variantOf(params) })),
    runs,
  }
}
