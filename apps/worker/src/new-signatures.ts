import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'

import { errorTokens } from '@flakemetry/core'
import type { Prisma, PrismaClient } from '@flakemetry/db'

import { clusterLabel, resolveClusterThreshold } from './clustering'
import type { ProcessContext } from './processor'
import { type FailureRecord, signFailure } from './rca'

type Transaction = Prisma.TransactionClient

export const COMPARED_ONE_BY_ONE = 20
export const COMPARED_PAIRS = 100_000_000

const SIGNATURES_PER_PAGE = 1_000
const LONGEST_TURN_MS = 50
const TRANSACTION_LIMITS = { timeout: 120_000, maxWait: 15_000 }

interface NewSignature {
  failures: FailureRecord[]
  normalizedHash: string
  formerHashes: string[]
  sampleMessage: string
  stackTemplate: string
  words: string[]
}

interface ComparedSignature {
  id: string
  clusterId: string | null
  words: readonly string[]
  lastSeenAt: Date
}

interface Match {
  signature: Omit<ComparedSignature, 'words'>
  similarity: number
  shared: number
}

const createTurns = (): (() => Promise<void>) => {
  let startedAt = Date.now()
  return async () => {
    if (Date.now() - startedAt < LONGEST_TURN_MS) return
    await setImmediate()
    startedAt = Date.now()
  }
}

const signAll = async (
  failures: readonly FailureRecord[],
  giveOthersATurn: () => Promise<void>,
): Promise<NewSignature[]> => {
  const signed = new Map<string, NewSignature>()
  for (const failure of failures) {
    await giveOthersATurn()
    const { message, signature } = signFailure(failure)
    const { normalizedHash, formerHashes, stackTemplate } = signature
    const same = signed.get(normalizedHash)
    if (same) {
      same.failures.push(failure)
      continue
    }
    const words = [...errorTokens(message, stackTemplate)]
    signed.set(normalizedHash, {
      failures: [failure],
      normalizedHash,
      formerHashes,
      sampleMessage: message,
      stackTemplate,
      words,
    })
  }
  return [...signed.values()]
}

const withoutStored = async (
  client: PrismaClient | Transaction,
  projectId: string,
  signatures: readonly NewSignature[],
): Promise<NewSignature[]> => {
  const hashes = signatures.flatMap(({ normalizedHash, formerHashes }) => [
    normalizedHash,
    ...formerHashes,
  ])
  const rows = await client.$queryRaw<{ hash: string }[]>`
    SELECT normalized_hash AS hash FROM error_signature
    WHERE project_id = ${projectId}::uuid AND normalized_hash = ANY(${hashes}::text[])
  `
  const stored = new Set(rows.map(({ hash }) => hash))
  return signatures.filter(
    ({ normalizedHash, formerHashes }) =>
      !stored.has(normalizedHash) && !formerHashes.some((hash) => stored.has(hash)),
  )
}

const createNearest = (signatures: readonly NewSignature[], threshold: number) => {
  const withWord = new Map<string, number | number[]>()
  for (const [index, { words }] of signatures.entries()) {
    for (const word of words) {
      const having = withWord.get(word)
      if (having === undefined) withWord.set(word, index)
      else if (typeof having === 'number') withWord.set(word, [having, index])
      else having.push(index)
    }
  }
  const matches: (Match | undefined)[] = signatures.map(() => undefined)
  const shared = new Uint32Array(signatures.length)

  const isNearer = (match: Match, than: Match | undefined): boolean => {
    if (!than) return true
    if (match.similarity !== than.similarity) return match.similarity > than.similarity
    if (match.shared !== than.shared) return match.shared > than.shared
    return match.signature.lastSeenAt > than.signature.lastSeenAt
  }

  return {
    matchOf: (index: number): Match | undefined => matches[index],
    offer: ({ words, ...signature }: ComparedSignature): void => {
      shared.fill(0)
      for (const word of words) {
        const having = withWord.get(word)
        if (having === undefined) continue
        if (typeof having === 'number') shared[having]! += 1
        else for (const index of having) shared[index]! += 1
      }
      for (const [index, count] of shared.entries()) {
        if (count === 0) continue
        const similarity = count / (words.length + signatures[index]!.words.length - count)
        if (similarity < threshold) continue
        const match = { signature, similarity, shared: count }
        if (isNearer(match, matches[index])) matches[index] = match
      }
    },
  }
}

const offerStored = async (
  tx: Transaction,
  projectId: string,
  limit: number,
  offer: (signature: ComparedSignature) => Promise<void>,
): Promise<void> => {
  const stored = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM error_signature
    WHERE project_id = ${projectId}::uuid
    ORDER BY last_seen_at DESC, id
    LIMIT ${limit + 1}
  `
  if (stored.length > limit) {
    process.stderr.write(
      `worker: project ${projectId} has more than ${limit} errors: the new ones of this run are ` +
        'compared with those seen last\n',
    )
  }
  const ids = stored.slice(0, limit).map(({ id }) => id)
  for (let start = 0; start < ids.length; start += SIGNATURES_PER_PAGE) {
    const page = ids.slice(start, start + SIGNATURES_PER_PAGE)
    const rows = await tx.$queryRaw<(Omit<ComparedSignature, 'words'> & { words: string })[]>`
      SELECT id::text AS id, cluster_id::text AS "clusterId", last_seen_at AS "lastSeenAt",
             coalesce(array_to_string(tokens, chr(10)), '') AS words
      FROM error_signature WHERE id = ANY(${page}::uuid[])
      ORDER BY id
    `
    for (const { words, ...row } of rows) await offer({ ...row, words: words.split('\n') })
  }
}

export const storeNewSignatures = async (
  prisma: PrismaClient,
  ctx: ProcessContext,
  failures: FailureRecord[],
): Promise<FailureRecord[]> => {
  if (failures.length <= COMPARED_ONE_BY_ONE) return failures
  const { orgId, projectId, now } = ctx
  const giveOthersATurn = createTurns()
  const signed = await signAll(failures, giveOthersATurn)
  const unknown = await withoutStored(prisma, projectId, signed)
  if (unknown.length <= COMPARED_ONE_BY_ONE) return failures

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`error-signatures:${projectId}`}, 0))
    `
    const signatures = await withoutStored(tx, projectId, unknown)
    if (signatures.length === 0) return
    const nearest = createNearest(signatures, resolveClusterThreshold())
    const offer = async (signature: ComparedSignature): Promise<void> => {
      nearest.offer(signature)
      await giveOthersATurn()
    }
    await offerStored(tx, projectId, Math.floor(COMPARED_PAIRS / signatures.length), offer)

    const clusters: Prisma.ErrorClusterCreateManyInput[] = []
    const created: Prisma.ErrorSignatureCreateManyInput[] = []
    const adopted: { id: string; clusterId: string }[] = []
    const seen = { firstSeenAt: now, lastSeenAt: now }
    for (const [
      index,
      { normalizedHash, sampleMessage, stackTemplate, words },
    ] of signatures.entries()) {
      const match = nearest.matchOf(index)?.signature
      const clusterId = match?.clusterId ?? randomUUID()
      if (!match?.clusterId) {
        clusters.push({
          id: clusterId,
          orgId,
          projectId,
          label: clusterLabel(sampleMessage),
          ...seen,
        })
      }
      if (match && !match.clusterId) {
        match.clusterId = clusterId
        adopted.push({ id: match.id, clusterId })
      }
      const id = randomUUID()
      created.push({
        id,
        orgId,
        projectId,
        normalizedHash,
        sampleMessage,
        stackTemplate,
        clusterId,
        tokens: words,
        occurrenceCount: 0,
        ...seen,
      })
      await offer({ id, clusterId, words, lastSeenAt: now })
    }

    await tx.errorCluster.createMany({ data: clusters })
    for (const { id, clusterId } of adopted) {
      await tx.errorSignature.update({ where: { id }, data: { clusterId } })
    }
    for (let start = 0; start < created.length; start += SIGNATURES_PER_PAGE) {
      await tx.errorSignature.createMany({
        data: created.slice(start, start + SIGNATURES_PER_PAGE),
      })
    }
    await ctx.confirmLease?.(tx)
  }, TRANSACTION_LIMITS)

  const withNewError = new Set(unknown.flatMap((signature) => signature.failures))
  return [...withNewError, ...failures.filter((failure) => !withNewError.has(failure))]
}
