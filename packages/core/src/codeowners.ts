export interface CodeownersRule {
  pattern: string
  owners: string[]
  section: string
  excludes: boolean
  path: PathGlob
}

const ANY: unique symbol = Symbol('any')
const ONE_CHARACTER: unique symbol = Symbol('one character')

type SegmentGlob = readonly (string | typeof ANY | typeof ONE_CHARACTER)[]
type Segment = string | SegmentGlob
export type PathGlob = readonly (Segment | typeof ANY)[]

const globMatches = <P, T>(
  pattern: readonly (P | typeof ANY)[],
  items: ArrayLike<T>,
  matches: (part: P, item: T) => boolean,
): boolean => {
  let part = 0
  let item = 0
  let afterAny = -1
  let resumeAt = 0
  while (item < items.length) {
    const expected = pattern[part]
    if (part < pattern.length && expected === ANY) {
      part += 1
      afterAny = part
      resumeAt = item
    } else if (part < pattern.length && matches(expected as P, items[item]!)) {
      part += 1
      item += 1
    } else if (afterAny >= 0) {
      resumeAt += 1
      item = resumeAt
      part = afterAny
    } else {
      return false
    }
  }
  while (pattern[part] === ANY) part += 1
  return part === pattern.length
}

const characterMatches = (part: string | typeof ONE_CHARACTER, character: string): boolean =>
  part === ONE_CHARACTER || part === character

const segmentMatches = (segment: Segment, name: string): boolean =>
  typeof segment === 'string'
    ? segment === name
    : globMatches<string | typeof ONE_CHARACTER, string>(segment, name, characterMatches)

const toSegment = (text: string): Segment => {
  const parts: (string | typeof ANY | typeof ONE_CHARACTER)[] = []
  for (let i = 0; i < text.length; i += 1) {
    const character = text[i]!
    if (character === '\\' && i + 1 < text.length) {
      i += 1
      parts.push(text[i]!)
    } else if (character === '*') {
      parts.push(ANY)
    } else if (character === '?') {
      parts.push(ONE_CHARACTER)
    } else {
      parts.push(character)
    }
  }
  return parts.every((part) => typeof part === 'string') ? parts.join('') : parts
}

const ANY_NAME: SegmentGlob = [ANY]

const compile = (pattern: string, isRelativeAnywhere: boolean): PathGlob => {
  const isFromRoot = pattern.startsWith('/')
  const names = pattern.replace(/^\//, '').split('/')
  const isFolder = names.at(-1) === ''
  if (isFolder) names.pop()
  const isAnywhere = !isFromRoot && (isRelativeAnywhere || names.length === 1)
  const segments = names.map((name): PathGlob[number] =>
    /^\*{2,}$/.test(name) ? ANY : toSegment(name),
  )
  const path: PathGlob = isAnywhere ? [ANY, ...segments] : segments
  if (isFolder || segments.at(-1) === ANY) return [...path, ANY_NAME, ANY]
  const isDirectlyInside = names.at(-1) === '*' && (isFromRoot || names.length > 1)
  return isDirectlyInside ? path : [...path, ANY]
}

const MAX_PATTERN_LENGTH = 512
const MAX_RULES = 2000

const SECTION = /^\^?\[([^\]]+)\](?:\[[\s\d]*\])?(?:\s(.*))?$/s
const ENTRY = /^((?:\\.|[^\s\\])+)(?:\s(.*))?$/s

const parseOwners = (text = ''): string[] => {
  const words = text.split(/\s+/).filter((word) => word.length > 0)
  const comment = words.findIndex((word) => word.startsWith('#'))
  return [...new Set(comment < 0 ? words : words.slice(0, comment))]
}

export const parseCodeowners = (text: string): CodeownersRule[] => {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
  const hasSections = lines.some((line) => SECTION.test(line))
  const rules: CodeownersRule[] = []
  let section = ''
  let sectionOwners: string[] = []
  for (const line of lines) {
    if (rules.length >= MAX_RULES) break
    const heading = SECTION.exec(line)
    if (heading) {
      section = heading[1]!.trim().toLowerCase()
      sectionOwners = parseOwners(heading[2])
      continue
    }
    const entry = ENTRY.exec(line)
    if (!entry) continue
    const excludes = entry[1]!.startsWith('!')
    const pattern = excludes ? entry[1]!.slice(1) : entry[1]!
    if (pattern.length === 0 || pattern === '/' || pattern.length > MAX_PATTERN_LENGTH) continue
    const owners = parseOwners(entry[2])
    rules.push({
      pattern,
      owners: owners.length > 0 ? owners : sectionOwners,
      section,
      excludes,
      path: compile(pattern, hasSections),
    })
  }
  return rules
}

export const matchCodeowners = (rules: readonly CodeownersRule[], filePath: string): string[] => {
  const path = filePath.replace(/^\.?\//, '').split('/')
  const ownersBySection = new Map<string, readonly string[] | null>()
  for (const { path: glob, section, excludes, owners } of rules) {
    const isExcluded = ownersBySection.get(section) === null
    if (isExcluded || !globMatches<Segment, string>(glob, path, segmentMatches)) continue
    ownersBySection.set(section, excludes ? null : owners)
  }
  return [...new Set([...ownersBySection.values()].flatMap((owners) => owners ?? []))]
}
