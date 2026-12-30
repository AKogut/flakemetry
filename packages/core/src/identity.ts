import { normalizeFilePath } from './fingerprint'

export interface IdentityCandidate {
  fingerprint: string
  suite: string
  title: string
  paramsHash: string | null
  filePath?: string
}

export interface ExistingIdentity {
  id: string
  fingerprint: string
  suite: string
  title: string
  paramsHash: string | null
  aliases: readonly string[]
  filePath?: string
  lastSeenAt?: Date
}

export type IdentityResolution =
  | { kind: 'exact'; identityId: string; level: 'L1' }
  | { kind: 'moved'; identityId: string; level: 'L2'; addAlias: string }
  | { kind: 'renamed'; identityId: string; level: 'L3'; addAlias: string; confidence: number }
  | { kind: 'new' }

export const RENAME_CONFIDENCE_THRESHOLD = 0.5

export const RENAME_AMBIGUITY_MARGIN = 0.2

export const RENAME_CANDIDATE_LIMIT = 5_000

export const RENAME_WORK_LIMIT = 500_000_000

export interface ResolveContext {
  presentTitleKeys?: ReadonlySet<string>
  seenIdentityIds?: ReadonlySet<string>
  renameWorkLimit?: number
  onRenamesSkipped?: (titles: number) => void
}

const movedKey = (node: { suite: string; title: string; paramsHash: string | null }): string =>
  [node.suite.trim(), node.title.trim(), node.paramsHash ?? ''].join('\u0000')

const groupBy = <T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

const WORDS_AND_SYMBOLS = /[\p{L}\p{N}][\p{L}\p{M}\p{N}\p{Join_Control}]*|\p{So}/gu

export type TitleWords = ReadonlySet<string>

export const titleWords = (title: string): TitleWords =>
  new Set(title.normalize('NFC').toLowerCase().match(WORDS_AND_SYMBOLS))

export const wordOverlap = (a: TitleWords, b: TitleWords): number => {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const word of a) if (b.has(word)) shared += 1
  return shared / (a.size + b.size - shared)
}

export const titleSimilarity = (a: string, b: string): number =>
  wordOverlap(titleWords(a), titleWords(b))

export const bucketTitleKey = (node: {
  filePath?: string
  suite: string
  paramsHash: string | null
  title: string
}): string => [node.filePath ?? '', node.suite, node.paramsHash ?? '', node.title].join('\u0000')

export const collectPresentTitleKeys = (
  executions: readonly {
    filePath?: string
    suite: string
    paramsHash: string | null
    title: string
  }[],
): Set<string> => new Set(executions.map(bucketTitleKey))

const renameBucket = (node: {
  filePath?: string
  suite: string
  paramsHash: string | null
}): string => [node.filePath, node.suite, node.paramsHash ?? ''].join('\u0000')

const matchFingerprints = (
  candidates: readonly IdentityCandidate[],
  existing: readonly ExistingIdentity[],
): { known: Map<string, ExistingIdentity>; unknown: Map<string, IdentityCandidate> } => {
  const owners = new Map<string, ExistingIdentity>()
  for (const entry of existing) for (const alias of entry.aliases) owners.set(alias, entry)
  for (const entry of existing) owners.set(entry.fingerprint, entry)

  const known = new Map<string, ExistingIdentity>()
  const unknown = new Map<string, IdentityCandidate>()
  for (const candidate of candidates) {
    const owner = owners.get(candidate.fingerprint)
    if (owner) known.set(candidate.fingerprint, owner)
    else unknown.set(candidate.fingerprint, candidate)
  }
  return { known, unknown }
}

export const findMoveCandidates = (
  candidates: readonly IdentityCandidate[],
  existing: readonly ExistingIdentity[],
): ExistingIdentity[] => {
  const { known, unknown } = matchFingerprints(candidates, existing)
  const present = new Set([...known.values()].map((entry) => entry.id))
  const wanted = new Set([...unknown.values()].map(movedKey))
  return existing.filter((entry) => !present.has(entry.id) && wanted.has(movedKey(entry)))
}

const fileName = (node: { filePath?: string }): string =>
  node.filePath == null ? '' : (normalizeFilePath(node.filePath).split('/').at(-1) ?? '')

const pairMoves = (
  arrived: readonly IdentityCandidate[],
  missing: readonly ExistingIdentity[],
): Map<string, ExistingIdentity> => {
  const [onlyArrived, ...otherArrived] = arrived
  const [onlyMissing, ...otherMissing] = missing
  if (onlyArrived && onlyMissing && otherArrived.length === 0 && otherMissing.length === 0) {
    return new Map([[onlyArrived.fingerprint, onlyMissing]])
  }

  const pairs = new Map<string, ExistingIdentity>()
  const missingByName = groupBy(missing, fileName)
  for (const [name, sameName] of groupBy(arrived, fileName)) {
    const left = missingByName.get(name) ?? []
    if (name !== '' && sameName.length === 1 && left.length === 1) {
      pairs.set(sameName[0]!.fingerprint, left[0]!)
    }
  }
  return pairs
}

interface KnownTitles {
  entries: ExistingIdentity[]
  wordCounts: number[]
  withWord: Map<string, number[]>
}

const lastSeenFirst = (a: ExistingIdentity, b: ExistingIdentity): number =>
  (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0)

const lastSeenTitles = (bucket: readonly ExistingIdentity[]): KnownTitles => {
  const entries = [...bucket].sort(lastSeenFirst).slice(0, RENAME_CANDIDATE_LIMIT)
  const wordCounts: number[] = []
  const withWord = new Map<string, number[]>()
  for (const [index, { title }] of entries.entries()) {
    const words = titleWords(title)
    wordCounts.push(words.size)
    for (const word of words) {
      const titles = withWord.get(word)
      if (titles) titles.push(index)
      else withWord.set(word, [index])
    }
  }
  return { entries, wordCounts, withWord }
}

const countSharedWords = (
  words: TitleWords,
  { entries, withWord }: KnownTitles,
): { shared: Uint32Array; work: number } => {
  const shared = new Uint32Array(entries.length)
  let work = 0
  for (const word of words) {
    const titles = withWord.get(word) ?? []
    for (const index of titles) shared[index]! += 1
    work += titles.length
  }
  return { shared, work }
}

const findRenamed = (
  candidate: IdentityCandidate,
  known: KnownTitles,
  seen: ReadonlySet<string>,
): { renamed: { entry: ExistingIdentity; confidence: number } | null; work: number } => {
  const words = titleWords(candidate.title)
  const { shared, work } = countSharedWords(words, known)
  let best: ExistingIdentity | null = null
  let confidence = 0
  let runnerUp = 0
  for (const [index, count] of shared.entries()) {
    if (count === 0) continue
    const entry = known.entries[index]!
    if (seen.has(entry.id) || entry.title === candidate.title) continue
    const similarity = count / (words.size + known.wordCounts[index]! - count)
    if (similarity > confidence) {
      runnerUp = confidence
      confidence = similarity
      best = entry
    } else if (similarity > runnerUp) {
      runnerUp = similarity
    }
  }
  const isAmbiguous =
    runnerUp >= RENAME_CONFIDENCE_THRESHOLD && confidence - runnerUp < RENAME_AMBIGUITY_MARGIN
  const isRenamed = confidence >= RENAME_CONFIDENCE_THRESHOLD && !isAmbiguous
  return { renamed: best && isRenamed ? { entry: best, confidence } : null, work }
}

export const resolveIdentities = (
  candidates: readonly IdentityCandidate[],
  existing: readonly ExistingIdentity[],
  context: ResolveContext = {},
): Map<string, IdentityResolution> => {
  const resolutions = new Map<string, IdentityResolution>()
  const { known, unknown } = matchFingerprints(candidates, existing)
  const seen = new Set(context.seenIdentityIds)
  for (const [fingerprint, entry] of known) {
    resolutions.set(fingerprint, { kind: 'exact', identityId: entry.id, level: 'L1' })
    seen.add(entry.id)
  }

  const missing = groupBy(
    existing.filter((entry) => !seen.has(entry.id)),
    movedKey,
  )
  for (const [key, arrived] of groupBy(unknown.values(), movedKey)) {
    const couldHaveMoved = missing.get(key)
    if (!couldHaveMoved) continue
    const moves = pairMoves(arrived, couldHaveMoved)
    for (const { fingerprint } of arrived) {
      const from = moves.get(fingerprint)
      if (from) seen.add(from.id)
      resolutions.set(
        fingerprint,
        from
          ? { kind: 'moved', identityId: from.id, level: 'L2', addAlias: fingerprint }
          : { kind: 'new' },
      )
    }
  }

  const present = context.presentTitleKeys
  const renameBuckets = groupBy(
    existing.filter(
      (entry) =>
        entry.filePath != null && !seen.has(entry.id) && !present?.has(bucketTitleKey(entry)),
    ),
    renameBucket,
  )
  const titlesByBucket = new Map<string, KnownTitles>()
  const workLimit = context.renameWorkLimit ?? RENAME_WORK_LIMIT
  let work = 0
  let skipped = 0
  for (const [fingerprint, candidate] of unknown) {
    if (resolutions.has(fingerprint)) continue
    resolutions.set(fingerprint, { kind: 'new' })
    const key = renameBucket(candidate)
    const beside = candidate.filePath == null ? undefined : renameBuckets.get(key)
    if (!beside) continue
    if (work >= workLimit) {
      skipped += 1
      continue
    }
    const titles = titlesByBucket.get(key) ?? lastSeenTitles(beside)
    titlesByBucket.set(key, titles)
    const found = findRenamed(candidate, titles, seen)
    work += found.work
    if (!found.renamed) continue
    const { entry, confidence } = found.renamed
    seen.add(entry.id)
    resolutions.set(fingerprint, {
      kind: 'renamed',
      identityId: entry.id,
      level: 'L3',
      addAlias: fingerprint,
      confidence,
    })
  }
  if (skipped > 0) context.onRenamesSkipped?.(skipped)

  return resolutions
}

export const resolveIdentity = (
  candidate: IdentityCandidate,
  existing: readonly ExistingIdentity[],
  context: ResolveContext = {},
): IdentityResolution =>
  resolveIdentities([candidate], existing, context).get(candidate.fingerprint) ?? { kind: 'new' }

export interface StitchedIdentity {
  fingerprint: string
  aliases: readonly { fingerprint: string; moved: boolean }[]
}

export const findAliasesOfOtherTests = (
  identity: StitchedIdentity,
  seenFingerprints: ReadonlySet<string>,
): string[] => {
  const places = new Map([[identity.fingerprint, false]])
  for (const { fingerprint, moved } of identity.aliases) {
    if (!places.has(fingerprint)) places.set(fingerprint, moved)
  }
  const [, ...others] = [...places].filter(([fingerprint]) => seenFingerprints.has(fingerprint))
  return others.filter(([, moved]) => moved).map(([fingerprint]) => fingerprint)
}
