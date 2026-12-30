import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { computeFingerprint, hashParams, normalizeFilePath } from '../fingerprint'
import {
  type ExistingIdentity,
  RENAME_AMBIGUITY_MARGIN,
  RENAME_CONFIDENCE_THRESHOLD,
  resolveIdentities,
  resolveIdentity,
  titleSimilarity,
} from '../identity'

const nonEmpty = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0)
const filePath = fc
  .array(nonEmpty, { minLength: 1, maxLength: 4 })
  .map((segments) => `${segments.join('/')}.spec.ts`)

const asExisting = (
  candidate: { fingerprint: string; suite: string; title: string; paramsHash: string | null },
  id = 'identity-1',
): ExistingIdentity => ({ ...candidate, id, aliases: [] })

const candidateFor = (path: string, suite: string, title: string, paramsHash: string | null) => ({
  fingerprint: computeFingerprint({ filePath: path, suite, title, paramsHash }),
  suite,
  title,
  paramsHash,
})

describe('identity properties', () => {
  it('resolves a moved file to the same identity for any path change', () => {
    fc.assert(
      fc.property(filePath, filePath, nonEmpty, nonEmpty, (from, to, suite, title) => {
        fc.pre(normalizeFilePath(from) !== normalizeFilePath(to))

        const original = candidateFor(from, suite, title, null)
        const afterMove = candidateFor(to, suite, title, null)
        const resolution = resolveIdentity(afterMove, [asExisting(original)])

        expect(resolution.kind).toBe('moved')
        if (resolution.kind === 'moved') expect(resolution.identityId).toBe('identity-1')
      }),
    )
  })

  it('treats a different title as a different identity even at the same path', () => {
    fc.assert(
      fc.property(filePath, nonEmpty, nonEmpty, nonEmpty, (path, suite, titleA, titleB) => {
        fc.pre(titleA.trim() !== titleB.trim())

        const original = candidateFor(path, suite, titleA, null)
        const renamed = candidateFor(path, suite, titleB, null)

        expect(renamed.fingerprint).not.toBe(original.fingerprint)
        expect(resolveIdentity(renamed, [asExisting(original)]).kind).toBe('new')
      }),
    )
  })

  it('resolves exactly when nothing changed', () => {
    fc.assert(
      fc.property(filePath, nonEmpty, nonEmpty, (path, suite, title) => {
        const candidate = candidateFor(path, suite, title, null)
        expect(resolveIdentity(candidate, [asExisting(candidate)]).kind).toBe('exact')
      }),
    )
  })

  it('resolves through an alias recorded by an earlier move', () => {
    fc.assert(
      fc.property(filePath, filePath, nonEmpty, nonEmpty, (from, to, suite, title) => {
        fc.pre(normalizeFilePath(from) !== normalizeFilePath(to))

        const original = candidateFor(from, suite, title, null)
        const afterMove = candidateFor(to, suite, title, null)
        const stitched: ExistingIdentity = {
          ...asExisting(original),
          aliases: [afterMove.fingerprint],
        }

        expect(resolveIdentity(afterMove, [stitched]).kind).toBe('exact')
      }),
    )
  })

  const folder = fc.constantFrom('src', 'lib', 'src/pages', 'e2e')
  const file = fc.constantFrom('cart', 'login', 'search', 'index')
  const place = fc.record({
    filePath: fc.tuple(folder, file).map(([at, name]) => `${at}/${name}.spec.ts`),
    title: fc.constantFrom('renders', 'renders ok', 'logs in'),
  })
  const placed = ({ filePath: path, title }: { filePath: string; title: string }) => ({
    ...candidateFor(path, '', title, null),
    filePath: path,
  })
  const places = fc.uniqueArray(place, { selector: (at) => placed(at).fingerprint, maxLength: 12 })
  const knownTests = fc.uniqueArray(place, {
    selector: (at) => placed(at).fingerprint,
    maxLength: 8,
  })
  const knownAs = (known: { filePath: string; title: string }[]): ExistingIdentity[] =>
    known.map((at, index) => ({ ...placed(at), id: `identity-${index}`, aliases: [] }))

  it('never gives two tests of one batch to the same identity', () => {
    fc.assert(
      fc.property(places, knownTests, fc.array(fc.nat(7)), (batch, known, seen) => {
        const resolutions = resolveIdentities(batch.map(placed), knownAs(known), {
          seenIdentityIds: new Set(seen.map((index) => `identity-${index}`)),
        })
        const given = [...resolutions.values()].flatMap((resolution) =>
          resolution.kind === 'new' ? [] : [resolution.identityId],
        )

        expect(resolutions.size).toBe(batch.length)
        expect(new Set(given).size).toBe(given.length)
      }),
      { numRuns: 300 },
    )
  })

  it('never moves a test that was seen in the same code', () => {
    fc.assert(
      fc.property(places, knownTests, (batch, known) => {
        const existing = knownAs(known)
        const resolutions = resolveIdentities(batch.map(placed), existing, {
          seenIdentityIds: new Set(existing.map(({ id }) => id)),
        })

        for (const { kind } of resolutions.values()) expect(['exact', 'new']).toContain(kind)
      }),
    )
  })

  it('finds the same moves in whatever order the files are reported', () => {
    fc.assert(
      fc.property(places, knownTests, fc.infiniteStream(fc.nat()), (batch, known, order) => {
        const moves = (candidates: ReturnType<typeof placed>[]) =>
          [...resolveIdentities(candidates, knownAs(known))]
            .filter(([, { kind }]) => kind === 'moved')
            .sort(([a], [b]) => a.localeCompare(b))
        const shuffled = batch
          .map((at) => ({ at, rank: order.next().value as number }))
          .sort((a, b) => a.rank - b.rank)
          .map(({ at }) => placed(at))

        expect(moves(shuffled)).toEqual(moves(batch.map(placed)))
      }),
    )
  })

  it('moves every file of a folder with it, whatever the titles', () => {
    const files = fc.uniqueArray(file, { minLength: 1 })
    fc.assert(
      fc.property(files, nonEmpty, (names, title) => {
        const existing = knownAs(names.map((name) => ({ filePath: `src/${name}.ts`, title })))
        const batch = names.map((name) => placed({ filePath: `src/pages/${name}.ts`, title }))
        const resolutions = resolveIdentities(batch, existing)

        expect(batch.map(({ fingerprint }) => resolutions.get(fingerprint))).toMatchObject(
          existing.map(({ id }) => ({ kind: 'moved', identityId: id })),
        )
      }),
    )
  })

  it('finds the renames that comparing every title with every other one finds', () => {
    const words = fc.constantFrom('pays', 'by', 'card', 'cash', 'shows', 'the', 'cart', 'again')
    const title = fc.array(words, { minLength: 1, maxLength: 6 }).map((all) => all.join(' '))
    const titles = fc.uniqueArray(title, { maxLength: 12 })
    const inFile = (each: string) => placed({ filePath: 'src/shop.spec.ts', title: each })

    fc.assert(
      fc.property(titles, titles, (arriving, known) => {
        const existing = knownAs(
          known.map((each) => ({ filePath: 'src/shop.spec.ts', title: each })),
        )
        const resolutions = resolveIdentities(arriving.map(inFile), existing)

        const taken = new Set(arriving.filter((each) => known.includes(each)))
        for (const each of arriving) {
          if (known.includes(each)) continue
          const ranked = known
            .filter((old) => !taken.has(old))
            .map((old) => ({ old, confidence: titleSimilarity(each, old) }))
            .sort((a, b) => b.confidence - a.confidence)
          const [best, runnerUp = { confidence: 0 }] = ranked
          const isRenamed =
            best !== undefined &&
            best.confidence >= RENAME_CONFIDENCE_THRESHOLD &&
            (runnerUp.confidence < RENAME_CONFIDENCE_THRESHOLD ||
              best.confidence - runnerUp.confidence >= RENAME_AMBIGUITY_MARGIN)
          if (isRenamed) taken.add(best.old)

          expect(resolutions.get(inFile(each).fingerprint)).toMatchObject(
            isRenamed
              ? {
                  kind: 'renamed',
                  identityId: `identity-${known.indexOf(best.old)}`,
                  confidence: best.confidence,
                }
              : { kind: 'new' },
          )
        }
      }),
      { numRuns: 1000 },
    )
  })

  it('normalizes paths idempotently', () => {
    fc.assert(
      fc.property(filePath, (path) => {
        const once = normalizeFilePath(path)
        expect(normalizeFilePath(once)).toBe(once)
      }),
    )
  })

  it('normalizes paths idempotently whatever dot and slash segments they carry', () => {
    const segment = fc.oneof(nonEmpty, fc.constantFrom('', '.', '..'))
    const messyPath = fc
      .tuple(
        fc.constantFrom('', '/', './', '/./', './/', '\\'),
        fc.array(segment, { minLength: 1, maxLength: 6 }),
        fc.constantFrom('/', '\\'),
      )
      .map(([prefix, segments, separator]) => `${prefix}${segments.join(separator)}.spec.ts`)

    fc.assert(
      fc.property(messyPath, (path) => {
        const once = normalizeFilePath(path)
        expect(normalizeFilePath(once)).toBe(once)
      }),
      { numRuns: 2000 },
    )
  })

  it('keeps every fingerprint the previous normalizer already produced', () => {
    const legacy = (path: string): string =>
      path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase()
    const plainSegment = nonEmpty.filter(
      (value) => !/[\\/]/.test(value) && value !== '.' && value !== '..',
    )
    const plainPath = fc
      .tuple(
        fc.constantFrom('', '/', '//', './', '.\\', '\\'),
        fc.array(plainSegment, { minLength: 1, maxLength: 5 }),
        fc.constantFrom('/', '\\'),
      )
      .map(([prefix, segments, separator]) => `${prefix}${segments.join(separator)}.spec.ts`)

    fc.assert(
      fc.property(plainPath, (path) => {
        expect(normalizeFilePath(path)).toBe(legacy(path))
      }),
      { numRuns: 2000 },
    )
  })

  it.each([
    ['/./ /!.spec.ts', ' /!.spec.ts'],
    ['/./tests/a.spec.ts', 'tests/a.spec.ts'],
    ['././tests/a.spec.ts', 'tests/a.spec.ts'],
    ['tests//a.spec.ts', 'tests/a.spec.ts'],
    ['tests/./a.spec.ts', 'tests/a.spec.ts'],
    ['tests/unit/../a.spec.ts', 'tests/a.spec.ts'],
    ['../e2e/a.spec.ts', '../e2e/a.spec.ts'],
    ['.\\E2E\\Auth\\Login.spec.ts', 'e2e/auth/login.spec.ts'],
  ])('normalizes %s to %s', (path, expected) => {
    expect(normalizeFilePath(path)).toBe(expected)
  })

  it('hashes params independently of key order', () => {
    fc.assert(
      fc.property(fc.dictionary(nonEmpty, fc.integer(), { maxKeys: 6 }), (params) => {
        const reversed = Object.fromEntries(Object.entries(params).reverse())
        expect(hashParams(params)).toBe(hashParams(reversed))
      }),
    )
  })

  it('keeps parameterized variants distinct', () => {
    fc.assert(
      fc.property(
        filePath,
        nonEmpty,
        nonEmpty,
        fc.integer(),
        fc.integer(),
        (path, suite, title, a, b) => {
          fc.pre(a !== b)

          const first = candidateFor(path, suite, title, hashParams({ case: a }))
          const second = candidateFor(path, suite, title, hashParams({ case: b }))

          expect(second.fingerprint).not.toBe(first.fingerprint)
          expect(resolveIdentity(second, [asExisting(first)]).kind).toBe('new')
        },
      ),
    )
  })
})
