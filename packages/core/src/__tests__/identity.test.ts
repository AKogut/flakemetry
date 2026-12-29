import { describe, expect, it, onTestFinished, vi } from 'vitest'

import {
  collectPresentTitleKeys,
  type ExistingIdentity,
  findAliasesOfOtherTests,
  findMoveCandidates,
  type IdentityCandidate,
  RENAME_CANDIDATE_LIMIT,
  RENAME_WORK_LIMIT,
  resolveIdentities,
  resolveIdentity,
  titleSimilarity,
  titleWords,
} from '../identity'

const existing: ExistingIdentity = {
  id: 'id-1',
  fingerprint: 'sha256:aaa',
  suite: 'auth',
  title: 'logs in',
  paramsHash: null,
  aliases: [],
}

describe('resolveIdentity', () => {
  it('matches an exact fingerprint at L1', () => {
    const result = resolveIdentity(
      { fingerprint: 'sha256:aaa', suite: 'auth', title: 'logs in', paramsHash: null },
      [existing],
    )
    expect(result).toEqual({ kind: 'exact', identityId: 'id-1', level: 'L1' })
  })

  it('matches a moved file at L2 and stitches the new fingerprint as an alias', () => {
    const result = resolveIdentity(
      { fingerprint: 'sha256:bbb', suite: 'auth', title: 'logs in', paramsHash: null },
      [existing],
    )
    expect(result).toEqual({
      kind: 'moved',
      identityId: 'id-1',
      level: 'L2',
      addAlias: 'sha256:bbb',
    })
  })

  it('resolves a previously stitched fingerprint via aliases at L1', () => {
    const withAlias: ExistingIdentity = { ...existing, aliases: ['sha256:bbb'] }
    const result = resolveIdentity(
      { fingerprint: 'sha256:bbb', suite: 'auth', title: 'logs in', paramsHash: null },
      [withAlias],
    )
    expect(result.kind).toBe('exact')
  })

  it('creates a new identity when the title genuinely changes', () => {
    const result = resolveIdentity(
      { fingerprint: 'sha256:ccc', suite: 'auth', title: 'signs in', paramsHash: null },
      [existing],
    )
    expect(result).toEqual({ kind: 'new' })
  })

  it('keeps parameterized cases distinct via params hash', () => {
    const paramA = { ...existing, id: 'id-a', fingerprint: 'sha256:pa', paramsHash: 'h-admin' }
    const result = resolveIdentity(
      { fingerprint: 'sha256:pb', suite: 'auth', title: 'logs in', paramsHash: 'h-guest' },
      [paramA],
    )
    expect(result.kind).toBe('new')
  })

  it('is stable under a file move: same identity survives, distinct under content change', () => {
    const moved = resolveIdentity(
      { fingerprint: 'sha256:moved', suite: 'auth', title: 'logs in', paramsHash: null },
      [existing],
    )
    const changed = resolveIdentity(
      { fingerprint: 'sha256:changed', suite: 'auth', title: 'logs out', paramsHash: null },
      [existing],
    )
    expect(moved.kind).toBe('moved')
    expect(changed.kind).toBe('new')
  })
})

const inFile: ExistingIdentity = {
  id: 'id-1',
  fingerprint: 'sha256:aaa',
  suite: 'auth',
  title: 'logs in',
  paramsHash: null,
  aliases: [],
  filePath: 'e2e/auth.spec.ts',
}

describe('resolveIdentity L3 rename', () => {
  it('stitches a close, unambiguous rename in the same file and stays confident', () => {
    const result = resolveIdentity(
      {
        fingerprint: 'sha256:new',
        suite: 'auth',
        title: 'logs in successfully',
        paramsHash: null,
        filePath: 'e2e/auth.spec.ts',
      },
      [inFile],
    )
    expect(result.kind).toBe('renamed')
    if (result.kind === 'renamed') {
      expect(result.identityId).toBe('id-1')
      expect(result.addAlias).toBe('sha256:new')
      expect(result.level).toBe('L3')
      expect(result.confidence).toBeGreaterThanOrEqual(0.5)
    }
  })

  it('does not rename when the title change is too large', () => {
    const result = resolveIdentity(
      {
        fingerprint: 'sha256:new',
        suite: 'auth',
        title: 'renders the dashboard',
        paramsHash: null,
        filePath: 'e2e/auth.spec.ts',
      },
      [inFile],
    )
    expect(result.kind).toBe('new')
  })

  it('does not rename across different files', () => {
    const result = resolveIdentity(
      {
        fingerprint: 'sha256:new',
        suite: 'auth',
        title: 'logs in successfully',
        paramsHash: null,
        filePath: 'e2e/other.spec.ts',
      },
      [inFile],
    )
    expect(result.kind).toBe('new')
  })

  it('refuses an ambiguous rename when two candidates match', () => {
    const a: ExistingIdentity = {
      ...inFile,
      id: 'id-a',
      fingerprint: 'sha256:a',
      title: 'logs in ok',
    }
    const b: ExistingIdentity = {
      ...inFile,
      id: 'id-b',
      fingerprint: 'sha256:b',
      title: 'logs in now',
    }
    const result = resolveIdentity(
      {
        fingerprint: 'sha256:new',
        suite: 'auth',
        title: 'logs in',
        paramsHash: null,
        filePath: 'e2e/auth.spec.ts',
      },
      [a, b],
    )
    expect(result.kind).toBe('new')
  })

  it('does not attempt a rename when file path is unknown', () => {
    const result = resolveIdentity(
      { fingerprint: 'sha256:new', suite: 'auth', title: 'logs in successfully', paramsHash: null },
      [inFile],
    )
    expect(result.kind).toBe('new')
  })
})

describe('titleSimilarity', () => {
  it.each([
    ['Ukrainian', 'Оплата карткою 1', 'Видалення кошика 1'],
    ['Greek', 'Πληρωμή με κάρτα API', 'Διαγραφή χρήστη API'],
    ['Arabic', 'الدفع بالبطاقة 1', 'حذف المستخدم 1'],
    ['Hindi', 'भुगतान सफल 1', 'लॉगिन विफल 1'],
    ['Chinese', '支付成功 1', '删除用户 1'],
    ['Korean', '결제 성공 1', '사용자 삭제 1'],
    ['emoji', '🔥 1', '💧 1'],
    ['English', 'pays by card 1', 'deletes the user 1'],
  ])('does not match %s titles that share only a number or a short word', (_script, a, b) => {
    expect(titleSimilarity(a, b)).toBeLessThan(0.5)
  })

  it.each([
    ['Ukrainian', 'користувач входить у систему', 'користувач входить у нову систему'],
    ['German', 'Prüft die Überweisung', 'Prüft die Überweisung erneut'],
    ['Arabic', 'الدفع بالبطاقة ينجح', 'الدفع بالبطاقة ينجح دائما'],
    ['Hindi', 'भुगतान सफल होता है', 'भुगतान सफल होता'],
    ['Korean', '결제 성공 확인', '결제 성공 다시 확인'],
  ])('matches %s titles that share most of their words', (_script, a, b) => {
    expect(titleSimilarity(a, b)).toBeGreaterThanOrEqual(0.5)
  })

  it('reads a letter with an accent alike however it is written', () => {
    const composed = 'café ouvre'.normalize('NFC')
    const decomposed = composed.normalize('NFD')
    expect(composed).not.toBe(decomposed)
    expect(titleSimilarity(composed, decomposed)).toBe(1)
  })

  it('does not take the variation mark of an emoji for a word', () => {
    expect([...titleWords('❤\uFE0F likes')]).toEqual(['❤', 'likes'])
    expect(titleSimilarity('❤\uFE0F', '✈\uFE0F')).toBe(0)
  })

  it('splits an ASCII title as before', () => {
    const titles = ['logs in', 'GET /api/v2/users?id=1 -> 200', "it's #1: a_b-c", '', '---']
    for (const title of titles) {
      const before = title
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length > 0)
      expect([...titleWords(title)]).toEqual([...new Set(before)])
    }
  })
})

describe('resolveIdentities in a file with many old titles', () => {
  const dynamic = (index: number, day: number): ExistingIdentity => ({
    id: `old-${index}`,
    fingerprint: `sha256:old-${index}`,
    suite: 'orders',
    title: `order ${index} at stamp ${index} is stored`,
    paramsHash: null,
    aliases: [],
    filePath: 'e2e/orders.spec.ts',
    lastSeenAt: new Date(Date.UTC(2026, 0, 1) + day * 1000),
  })
  const renamed: IdentityCandidate = {
    fingerprint: 'sha256:new',
    suite: 'orders',
    title: 'shows the empty cart page',
    paramsHash: null,
    filePath: 'e2e/orders.spec.ts',
  }
  const known = (day: number): ExistingIdentity => ({
    ...dynamic(0, day),
    id: 'cart',
    fingerprint: 'sha256:cart',
    title: 'shows the empty cart',
  })
  const old = Array.from({ length: RENAME_CANDIDATE_LIMIT }, (_, index) =>
    dynamic(index + 1, index),
  )

  it('still finds a rename of a test seen lately, wherever it stands in the list', () => {
    for (const existing of [
      [known(RENAME_CANDIDATE_LIMIT), ...old],
      [...old, known(RENAME_CANDIDATE_LIMIT)],
    ]) {
      expect(resolveIdentities([renamed], existing).get('sha256:new')).toMatchObject({
        kind: 'renamed',
        identityId: 'cart',
      })
    }
  })

  it('does not look past the limit of the tests seen last', () => {
    expect(resolveIdentities([renamed], [known(-1), ...old]).get('sha256:new')).toMatchObject({
      kind: 'new',
    })
  })

  it('splits every title into words once, however many pairs it compares', () => {
    const batch = Array.from({ length: 100 }, (_, index) => ({
      ...renamed,
      fingerprint: `sha256:new-${index}`,
      title: `order ${index + 1_000_000} at stamp ${index + 1_000_000} is stored`,
    }))
    const normalize = vi.spyOn(String.prototype, 'normalize')
    onTestFinished(() => normalize.mockRestore())

    expect(resolveIdentities(batch, old).size).toBe(batch.length)
    expect(normalize.mock.calls.length).toBe(batch.length + old.length)
  })
})

describe('resolveIdentities in a run that renames many tests', () => {
  const inOneFile = (count: number, prefix: string, titleOf: (index: number) => string) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${prefix}-${index}`,
      fingerprint: `sha256:${prefix}-${index}`,
      suite: 'orders',
      title: titleOf(index),
      paramsHash: null,
      aliases: [],
      filePath: 'e2e/orders.spec.ts',
    }))
  const longTitle = Array.from({ length: 150 }, (_, index) => `w${index}`).join(' ')

  it('keeps the history of every test when a whole file of long titles is renamed', () => {
    const own = (index: number) => Array.from({ length: 100 }, (_, word) => `t${index}x${word}`)
    const old = inOneFile(1_000, 'old', (index) => `${longTitle} ${own(index).join(' ')}`)
    const renamed = inOneFile(1_000, 'new', (index) => `${old[index]!.title} again`)
    const onRenamesSkipped = vi.fn()

    const resolutions = resolveIdentities(renamed, old, { onRenamesSkipped })

    expect(
      renamed.map(({ fingerprint }) => {
        const resolution = resolutions.get(fingerprint)
        return resolution?.kind === 'renamed' ? resolution.identityId : resolution?.kind
      }),
    ).toEqual(old.map(({ id }) => id))
    expect(onRenamesSkipped).not.toHaveBeenCalled()
  })

  it('stops looking for renames at the limit and says how many titles it left out', () => {
    const alike = RENAME_CANDIDATE_LIMIT - 1
    const old = inOneFile(alike, 'old', (index) => `${longTitle} old${index}`)
    const searched = Math.ceil(RENAME_WORK_LIMIT / (150 * alike))
    const leftOut = 200
    const added = inOneFile(searched + leftOut, 'new', (index) => `${longTitle} new${index}`)
    const last = { ...added.at(-1)!, title: 'pays by card again' }
    const onRenamesSkipped = vi.fn()

    const resolutions = resolveIdentities(
      [...added.slice(0, -1), last],
      [{ ...old[0]!, id: 'card', fingerprint: 'sha256:card', title: 'pays by card' }, ...old],
      { onRenamesSkipped },
    )

    expect(onRenamesSkipped.mock.calls).toEqual([[leftOut]])
    expect(resolutions.size).toBe(added.length)
    expect(resolutions.get(last.fingerprint)).toEqual({ kind: 'new' })
  })
})

describe('resolveIdentity neighbor context', () => {
  const bucket = {
    suite: 'auth',
    paramsHash: null,
    filePath: 'e2e/auth.spec.ts',
    aliases: [] as string[],
  }
  const candidate = {
    fingerprint: 'sha256:new',
    suite: 'auth',
    title: 'logs in',
    paramsHash: null,
    filePath: 'e2e/auth.spec.ts',
  }

  it('refuses to rename onto a test that is still running in the same batch', () => {
    const alive: ExistingIdentity = {
      ...bucket,
      id: 'id-alive',
      fingerprint: 'a',
      title: 'logs in ok',
    }
    const present = collectPresentTitleKeys([
      { ...bucket, title: 'logs in ok' },
      { ...bucket, title: 'logs in' },
    ])

    expect(resolveIdentity(candidate, [alive]).kind).toBe('renamed')
    expect(resolveIdentity(candidate, [alive], { presentTitleKeys: present }).kind).toBe('new')
  })

  it('uses the batch to disambiguate: the test that disappeared is the renamed one', () => {
    const gone: ExistingIdentity = {
      ...bucket,
      id: 'id-gone',
      fingerprint: 'a',
      title: 'logs in ok',
    }
    const alive: ExistingIdentity = {
      ...bucket,
      id: 'id-alive',
      fingerprint: 'b',
      title: 'logs in now',
    }
    const present = collectPresentTitleKeys([
      { ...bucket, title: 'logs in now' },
      { ...bucket, title: 'logs in' },
    ])

    expect(resolveIdentity(candidate, [gone, alive]).kind).toBe('new')

    const resolved = resolveIdentity(candidate, [gone, alive], { presentTitleKeys: present })
    expect(resolved.kind).toBe('renamed')
    if (resolved.kind === 'renamed') expect(resolved.identityId).toBe('id-gone')
  })

  it('picks a clearly better candidate but still refuses a close call', () => {
    const near: ExistingIdentity = {
      ...bucket,
      id: 'id-near',
      fingerprint: 'a',
      title: 'logs in with a valid password',
    }
    const far: ExistingIdentity = { ...bucket, id: 'id-far', fingerprint: 'b', title: 'logs in ok' }

    const clear = resolveIdentity({ ...candidate, title: 'logs in with a valid password today' }, [
      near,
      far,
    ])
    expect(clear.kind).toBe('renamed')
    if (clear.kind === 'renamed') expect(clear.identityId).toBe('id-near')

    const tie: ExistingIdentity = {
      ...bucket,
      id: 'id-tie',
      fingerprint: 'c',
      title: 'logs in now',
    }
    expect(resolveIdentity(candidate, [far, tie]).kind).toBe('new')
  })
})

describe('resolveIdentities with one name in several files', () => {
  const inPath = (filePath: string, title = 'renders') => ({
    fingerprint: `fp:${filePath}:${title}`,
    suite: '',
    title,
    paramsHash: null,
    filePath,
  })
  const known = (filePath: string, title = 'renders', aliases: string[] = []) => ({
    ...inPath(filePath, title),
    id: `id:${filePath}`,
    aliases,
  })
  const kinds = (...args: Parameters<typeof resolveIdentities>) =>
    [...args[0]].map(({ fingerprint }) => {
      const resolution = resolveIdentities(...args).get(fingerprint)!
      return resolution.kind === 'new'
        ? 'new'
        : `${resolution.kind} ${resolution.identityId.slice(3)}`
    })

  it('starts a test for each file of the first run', () => {
    expect(kinds([inPath('cart.ts'), inPath('login.ts'), inPath('cart.ts')], [])).toEqual([
      'new',
      'new',
      'new',
    ])
  })

  it('does not take a test that is still in the batch for a moved one', () => {
    expect(kinds([inPath('login.ts'), inPath('cart.ts')], [known('cart.ts')])).toEqual([
      'new',
      'exact cart.ts',
    ])
  })

  it('does not take a test that is in the batch at an alias for a moved one', () => {
    const moved = known('cart.ts', 'renders', [inPath('shop/cart.ts').fingerprint])
    expect(kinds([inPath('login.ts'), inPath('shop/cart.ts')], [moved])).toEqual([
      'new',
      'exact cart.ts',
    ])
  })

  it('does not take a test seen elsewhere in the same code for a moved one', () => {
    const existing = [known('cart.ts')]
    expect(kinds([inPath('login.ts')], existing)).toEqual(['moved cart.ts'])
    expect(
      kinds([inPath('login.ts')], existing, { seenIdentityIds: new Set(['id:cart.ts']) }),
    ).toEqual(['new'])
  })

  it('pairs the files of a moved folder by their names, in any case and with any separator', () => {
    const existing = [known('src/cart.ts'), known('src/login.ts')]
    expect(kinds([inPath('pages\\Login.ts'), inPath('pages/cart.ts')], existing)).toEqual([
      'moved src/login.ts',
      'moved src/cart.ts',
    ])
  })

  it.each([
    ['two known tests', ['c.ts'], ['a.ts', 'b.ts']],
    ['two known tests with the name of the new file', ['c/x.ts'], ['a/x.ts', 'b/x.ts']],
    ['two new files', ['b.ts', 'c.ts'], ['a.ts']],
    ['two new files with the name of the known one', ['b/x.ts', 'c/x.ts'], ['a/x.ts']],
  ])('starts new tests when %s could be the move', (_, arrived, missing) => {
    const resolved = kinds(
      arrived.map((path) => inPath(path)),
      missing.map((path) => known(path)),
    )
    expect(resolved).toEqual(arrived.map(() => 'new'))
  })

  it('does not guess a rename once the move is ambiguous', () => {
    const existing = [known('a.ts'), known('b.ts'), known('c.ts', 'renders ok')]
    expect(kinds([inPath('c.ts')], existing)).toEqual(['new'])
  })

  it('still finds a rename when the test with the new title lives on in another file', () => {
    const existing = [known('a.ts'), known('c.ts', 'renders ok')]
    expect(kinds([inPath('a.ts'), inPath('c.ts')], existing)).toEqual([
      'exact a.ts',
      'renamed c.ts',
    ])
  })

  it('never gives one known test to a moved and to a renamed one', () => {
    const batch = [inPath('a.ts', 'renders ok'), inPath('b.ts')]
    expect(kinds(batch, [known('a.ts')])).toEqual(['new', 'moved a.ts'])
  })

  it('gives a known test to only one of two tests with a similar title', () => {
    const batch = [inPath('cart.ts'), inPath('cart.ts', 'renders ok now')]
    expect(kinds(batch, [known('cart.ts', 'renders ok')])).toEqual(['renamed cart.ts', 'new'])
  })

  it('names the known tests whose move is in question', () => {
    const existing = [known('a.ts'), known('b.ts'), known('c.ts', 'logs in')]
    const ids = (paths: string[]) =>
      findMoveCandidates(
        paths.map((path) => inPath(path)),
        existing,
      ).map(({ id }) => id)

    expect(ids(['a.ts', 'b.ts'])).toEqual([])
    expect(ids(['a.ts', 'd.ts'])).toEqual(['id:b.ts'])
  })
})

describe('findAliasesOfOtherTests', () => {
  const identity = {
    fingerprint: 'own',
    aliases: [
      { fingerprint: 'first', moved: true },
      { fingerprint: 'renamed', moved: false },
      { fingerprint: 'second', moved: true },
    ],
  }

  it.each([
    [[], []],
    [['own'], []],
    [['second'], []],
    [['own', 'first'], ['first']],
    [['own', 'renamed'], []],
    [['own', 'renamed', 'second'], ['second']],
    [['first', 'second'], ['second']],
    [
      ['own', 'first', 'second'],
      ['first', 'second'],
    ],
  ])('seen at %j, gives back %j', (seen, expected) => {
    expect(findAliasesOfOtherTests(identity, new Set(seen))).toEqual(expected)
  })

  it('does not separate a place from itself when it is listed twice', () => {
    const twice = { fingerprint: 'first', moved: true }
    expect(
      findAliasesOfOtherTests({ fingerprint: 'own', aliases: [twice, twice] }, new Set(['first'])),
    ).toEqual([])
  })
})
