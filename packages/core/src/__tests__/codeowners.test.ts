import { describe, expect, it } from 'vitest'

import { matchCodeowners, parseCodeowners } from '../codeowners'

const CODEOWNERS = `
# comment line
*                       @org/default
*.spec.ts               @org/qa
/e2e/                   @org/e2e-team
apps/web/**             @web-lead
docs/*                  @org/writers
`

describe('parseCodeowners', () => {
  it('skips comments and blank lines and keeps owners', () => {
    const rules = parseCodeowners(CODEOWNERS)
    expect(rules).toHaveLength(5)
    expect(rules[0]?.owners).toEqual(['@org/default'])
  })
})

describe('matchCodeowners', () => {
  const rules = parseCodeowners(CODEOWNERS)

  it('applies the last matching rule (CODEOWNERS precedence)', () => {
    expect(matchCodeowners(rules, 'src/util.ts')).toEqual(['@org/default'])
    expect(matchCodeowners(rules, 'login.spec.ts')).toEqual(['@org/qa'])
  })

  it('matches a filename glob at any directory depth', () => {
    expect(matchCodeowners(rules, 'src/auth/login.spec.ts')).toEqual(['@org/qa'])
  })

  it('lets a later rule override an earlier one for the same path', () => {
    expect(matchCodeowners(rules, 'e2e/auth/login.spec.ts')).toEqual(['@org/e2e-team'])
  })

  it('matches an anchored directory and everything under it', () => {
    expect(matchCodeowners(rules, 'e2e/checkout.ts')).toEqual(['@org/e2e-team'])
    expect(matchCodeowners(rules, 'src/e2e/checkout.ts')).toEqual(['@org/default'])
  })

  it('honours ** across segments but * within one segment', () => {
    expect(matchCodeowners(rules, 'apps/web/src/components/a.tsx')).toEqual(['@web-lead'])
    expect(matchCodeowners(rules, 'docs/guide.md')).toEqual(['@org/writers'])
    expect(matchCodeowners(rules, 'docs/sub/guide.md')).toEqual(['@org/default'])
  })

  it('returns no owners when nothing matches', () => {
    expect(matchCodeowners([], 'anything.ts')).toEqual([])
  })
})

const ownersOf = (file: string, path: string): string[] =>
  matchCodeowners(parseCodeowners(file), path)

describe('CODEOWNERS on GitHub', () => {
  it.each([
    ['/tests/checkout @pay', 'tests/checkout/a.spec.ts', ['@pay']],
    ['/tests @qa', 'tests/a.spec.ts', ['@qa']],
    ['**/logs @octocat', 'build/logs/x.ts', ['@octocat']],
    ['/apps/ @octocat\n/apps/github @doctocat', 'apps/github/a.ts', ['@doctocat']],
    ['/apps/ @octocat\n/apps/github', 'apps/github/a.ts', []],
    ['/apps/ @octocat\n/apps/github', 'apps/web/a.ts', ['@octocat']],
    ['/apps/ @octocat\n/apps/github # nobody', 'apps/github/a.ts', []],
    ['*.js @js-owner #a comment', 'a.js', ['@js-owner']],
    ['*.js @js-owner # ask @boss', 'a.js', ['@js-owner']],
    ['/tests/a\\ b.spec.ts @qa', 'tests/a b.spec.ts', ['@qa']],
    ['/my\\ tests/ @qa @web', 'my tests/deep/a.spec.ts', ['@qa', '@web']],
    ['* @one @two', 'deep/in/a.ts', ['@one', '@two']],
    ['*.go docs@example.com', 'cmd/main.go', ['docs@example.com']],
    ['/build/logs/ @doctocat', 'build/logs/deep/x.log', ['@doctocat']],
    ['/build/logs/ @doctocat', 'x/build/logs/x.log', []],
    ['docs/* docs@example.com', 'docs/getting-started.md', ['docs@example.com']],
    ['docs/* docs@example.com', 'docs/build-app/troubleshooting.md', []],
    ['/* @root', 'a.ts', ['@root']],
    ['/* @root', 'src/a.ts', []],
    ['apps/ @octocat', 'x/apps/y/a.ts', ['@octocat']],
    ['checkout @pay', 'tests/checkout/a.spec.ts', ['@pay']],
    ['tests/checkout @pay', 'x/tests/checkout/a.spec.ts', []],
    ['/test-* @qa', 'test-e2e/deep/a.spec.ts', ['@qa']],
    ['/e2e/** @e', 'e2e/a/b.ts', ['@e']],
    ['/e2e/**/pay @e', 'e2e/a/b/pay/c.ts', ['@e']],
    ['/e2e/**/pay @e', 'e2e/pay/c.ts', ['@e']],
    ['/e2e/*/pay @e', 'e2e/a/b/pay/c.ts', []],
    ['/a?c.ts @e', 'abc.ts', ['@e']],
    ['/a?c.ts @e', 'a/c.ts', []],
    ['/app/[id]/page.ts @web', 'app/[id]/page.ts', ['@web']],
    ['/app/[id]/page.ts @web', 'app/i/page.ts', []],
    ['/Tests/ @qa', 'tests/a.ts', []],
    ['/ @root', 'src/a.ts', []],
  ])('%j gives %s to %j', (file, path, owners) => {
    expect(ownersOf(file, path)).toEqual(owners)
  })
})

describe('CODEOWNERS on GitLab', () => {
  const FILE = `
* @admin

[README Owners]
README.md @user1 @user2
internal/README.md @user4

^[Documentation][2] @docs-team
docs/
*.md
!CHANGELOG.md
CHANGELOG.md @late

[Database] @database-team @agarcia
model/db/
model/db/setup.md @docs-team

[readme owners]
README.md @user3
`

  it.each([
    ['takes the last match of each section', 'README.md', ['@admin', '@user3', '@docs-team']],
    ['uses the default owners of a section', 'docs/a/b.txt', ['@admin', '@docs-team']],
    ['takes several default owners', 'model/db/a.sql', ['@admin', '@database-team', '@agarcia']],
    ['prefers the owners beside a path', 'model/db/setup.md', ['@admin', '@docs-team']],
    [
      'finds a relative path in any folder',
      'x/model/db/a.sql',
      ['@admin', '@database-team', '@agarcia'],
    ],
    ['keeps an excluded file out of its section only', 'CHANGELOG.md', ['@admin']],
  ])('%s', (_rule, path, owners) => {
    expect(ownersOf(FILE, path)).toEqual(owners)
  })

  it('leaves a file without owners when its section names none', () => {
    expect(ownersOf('[Docs]\n/docs/ @docs\n/docs/open/', 'docs/open/a.md')).toEqual([])
  })

  it('does not take a heading for a path', () => {
    const file = '* @admin\n[Docs] @docs\n^[Optional][3] @opt'
    expect(parseCodeowners(file).map(({ pattern }) => pattern)).toEqual(['*'])
    expect(ownersOf(file, '[Docs]')).toEqual(['@admin'])
  })

  it('excludes files in a file without sections too', () => {
    const file = '* @admin\n!pom.xml'
    expect(ownersOf(file, 'pom.xml')).toEqual([])
    expect(ownersOf(file, 'a.xml')).toEqual(['@admin'])
  })
})

describe('parseCodeowners hardening', () => {
  it('matches many separate stars in linear time', () => {
    const start = performance.now()
    expect(ownersOf(`${'*a'.repeat(200)}*b @org/default`, 'a'.repeat(50_000))).toEqual([])
    expect(ownersOf(`${'**/a/'.repeat(100)}b @org/default`, `${'a/'.repeat(20_000)}c`)).toEqual([])
    expect(performance.now() - start).toBeLessThan(5_000)
  })

  it('matches adversarial star runs in linear time', () => {
    const rules = parseCodeowners(`${'*'.repeat(60)}x @org/default`)
    const input = `${'a'.repeat(50_000)}!`
    const start = performance.now()
    const owners = matchCodeowners(rules, input)
    expect(performance.now() - start).toBeLessThan(1_000)
    expect(owners).toEqual([])
  })

  it('matches adversarial globstar runs in linear time', () => {
    const rules = parseCodeowners(`${'**/'.repeat(40)}x @org/default`)
    const input = `${'a/'.repeat(20_000)}b`
    const start = performance.now()
    const owners = matchCodeowners(rules, input)
    expect(performance.now() - start).toBeLessThan(1_000)
    expect(owners).toEqual([])
  })

  it('caps pattern length and rule count', () => {
    const long = `${'a'.repeat(600)} @org/a`
    expect(parseCodeowners(long)).toHaveLength(0)
    const many = Array.from({ length: 2_500 }, (_, i) => `p${i}.ts @org/a`).join('\n')
    expect(parseCodeowners(many)).toHaveLength(2_000)
  })
})
