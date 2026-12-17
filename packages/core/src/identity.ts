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
}

export type IdentityResolution =
  | { kind: 'exact'; identityId: string; level: 'L1' }
  | { kind: 'moved'; identityId: string; level: 'L2'; addAlias: string }
  | { kind: 'renamed'; identityId: string; level: 'L3'; addAlias: string; confidence: number }
  | { kind: 'new' }

export const RENAME_CONFIDENCE_THRESHOLD = 0.5

export const RENAME_AMBIGUITY_MARGIN = 0.2

export interface ResolveContext {
  presentTitleKeys?: ReadonlySet<string>
  seenIdentityIds?: ReadonlySet<string>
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

const titleTokens = (title: string): Set<string> =>
  new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 0),
  )

export const titleSimilarity = (a: string, b: string): number => {
  const ta = titleTokens(a)
  const tb = titleTokens(b)
  if (ta.size === 0 || tb.size === 0) return 0
  let intersection = 0
  for (const token of ta) if (tb.has(token)) intersection += 1
  const union = ta.size + tb.size - intersection
  return union === 0 ? 0 : intersection / union
}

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

const findRenamed = (
  candidate: IdentityCandidate,
  sameBucket: readonly ExistingIdentity[],
): { entry: ExistingIdentity; confidence: number } | null => {
  const matches = sameBucket
    .filter((entry) => entry.title !== candidate.title)
    .map((entry) => ({ entry, confidence: titleSimilarity(entry.title, candidate.title) }))
    .filter((match) => match.confidence >= RENAME_CONFIDENCE_THRESHOLD)
    .sort((a, b) => b.confidence - a.confidence)

  const [best, runnerUp] = matches
  if (!best) return null
  return !runnerUp || best.confidence - runnerUp.confidence >= RENAME_AMBIGUITY_MARGIN ? best : null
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
    existing.filter((entry) => entry.filePath != null && !present?.has(bucketTitleKey(entry))),
    renameBucket,
  )
  for (const [fingerprint, candidate] of unknown) {
    if (resolutions.has(fingerprint)) continue
    const bucket = candidate.filePath == null ? [] : renameBuckets.get(renameBucket(candidate))
    const renamed = findRenamed(
      candidate,
      (bucket ?? []).filter((entry) => !seen.has(entry.id)),
    )
    if (renamed) seen.add(renamed.entry.id)
    resolutions.set(
      fingerprint,
      renamed
        ? {
            kind: 'renamed',
            identityId: renamed.entry.id,
            level: 'L3',
            addAlias: fingerprint,
            confidence: renamed.confidence,
          }
        : { kind: 'new' },
    )
  }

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
