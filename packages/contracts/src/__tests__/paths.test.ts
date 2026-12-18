import { describe, expect, it } from 'vitest'

import { isAbsolutePath, pathInside } from '../paths'

describe('pathInside', () => {
  it.each([
    ['/srv/app', '/srv/app/tests/a.php', 'tests/a.php'],
    ['/srv/app/', '/srv/app/tests/a.php', 'tests/a.php'],
    ['/', '/tests/a.php', 'tests/a.php'],
    ['/srv/app', '/srv/app/a\\b.php', 'a\\b.php'],
    ['/srv/app', '/srv/app/', null],
    ['/srv/app', '/srv/app', null],
    ['/srv/app', '/srv/application/a.php', null],
    ['/srv/app', '/srv/App/a.php', null],
    ['/srv/app', 'tests/a.php', null],
    ['D:\\a\\app', 'D:\\a\\app\\tests\\a.php', 'tests/a.php'],
    ['D:\\a\\app\\', 'd:/A/app/tests/a.php', 'tests/a.php'],
    ['D:/a/app', 'D:\\a\\app\\Tests\\A.php', 'Tests/A.php'],
    ['D:\\', 'D:\\tests\\a.php', 'tests/a.php'],
    ['D:\\a\\app', 'C:\\a\\app\\tests\\a.php', null],
    ['\\\\host\\share', '\\\\host\\share\\tests\\a.php', 'tests/a.php'],
  ])('in %s reads %s as %s', (folder, path, inside) => {
    expect(pathInside(folder, path)).toBe(inside)
  })

  it('takes a folder with very many slashes', () => {
    const folder = `${'/'.repeat(200_000)}app`

    expect(pathInside(folder, `${folder}/a.php`)).toBe('a.php')
  }, 5_000)
})

describe('isAbsolutePath', () => {
  it.each(['/app', '/', 'C:\\app', 'c:/app', '\\\\host\\share'])('is true for %s', (path) => {
    expect(isAbsolutePath(path)).toBe(true)
  })

  it.each(['app', './app', '../app', 'C:app', 'a/b:c/d', ''])('is false for %j', (path) => {
    expect(isAbsolutePath(path)).toBe(false)
  })
})
