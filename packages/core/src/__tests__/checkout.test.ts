import { describe, expect, it } from 'vitest'

import { checkoutRoots, withoutCheckout } from '../checkout'
import { computeErrorSignature } from '../error-signature'

const MESSAGE = 'expected undefined to be defined'
const TEST = 'tests/cart.test.ts'

const vitestStack = (root: string, separator = '/'): string =>
  [
    `AssertionError: ${MESSAGE}`,
    `    at total (${root}/src/cart.ts:12:9)`,
    `    at ${root}/tests/cart.test.ts:8:3`,
    `    at file://${/^[a-z]:/i.test(root) ? '/' : ''}${root}/node_modules/vitest/dist/runner.js:4:1`,
    '    at processTicksAndRejections (node:internal/process/task_queues:105:5)',
  ]
    .map((line) => (separator === '/' ? line : line.replace(/(?<!node:.*)\//g, separator)))
    .join('\n')

const hashOf = (stack: string, filePath: string | null = TEST, message = MESSAGE): string =>
  computeErrorSignature(message, stack, { filePath }).normalizedHash

describe('one failure in another checkout folder', () => {
  const here = hashOf(vitestStack('/home/runner/work/shop/shop'))

  it.each([
    ['GitLab', vitestStack('/builds/acme/shop')],
    ['macOS', vitestStack('/Users/ann/Development/shop')],
    ['a container', vitestStack('/app')],
    ['a folder with a space', vitestStack('/var/jenkins_home/workspace/My Job')],
    ['a folder with brackets', vitestStack('/srv/shop (copy)')],
    ['Windows', vitestStack('D:\\a\\shop\\shop', '\\')],
    ['Windows with forward slashes', vitestStack('d:/a/shop/shop')],
    ['a Windows home with a space', vitestStack('C:\\Users\\Ann Lee\\shop', '\\')],
  ])('has the same signature on %s', (_, stack) => {
    expect(hashOf(stack)).toBe(here)
  })

  it('has the same signature when every frame is a file URL', () => {
    const asUrls = (root: string): string =>
      [
        `Error: ${MESSAGE}`,
        `    at file://${root}/src/cart.ts:1:2`,
        `    at file://${root}/${TEST}:3:4`,
      ].join('\n')
    expect(hashOf(asUrls('/builds/acme/shop'))).toBe(hashOf(asUrls('/D:/a/shop')))
  })

  it('leaves the folder out of the message too', () => {
    const inFolder = (root: string): string =>
      hashOf(vitestStack(root), TEST, `No snapshot at ${root}/tests/__snapshots__/cart.snap`)
    expect(inFolder('/builds/acme/shop')).toBe(inFolder('/home/runner/work/shop/shop'))
  })

  it('finds the folder by its libraries when the test is not in the stack', () => {
    const inHook = (root: string): string =>
      [
        'Error: the server did not start',
        `    at startServer (${root}/support/server.ts:4:9)`,
        `    at ${root}/node_modules/.pnpm/vitest@5.1.2/node_modules/vitest/dist/runner.js:4:1`,
      ].join('\n')
    expect(hashOf(inHook('/builds/acme/shop'))).toBe(hashOf(inHook('/home/ci/shop')))
    expect(computeErrorSignature('x', inHook('/home/ci/shop')).stackTemplate).toContain(
      '(support/server.ts:N:N)',
    )
  })

  it('works for the plain paths of PHPUnit', () => {
    const phpunit = (root: string): string =>
      [
        `Failed asserting that null is true.`,
        '',
        `${root}/src/Cart.php:31`,
        `${root}/tests/CartTest.php:12`,
      ].join('\n')
    expect(hashOf(phpunit('/builds/acme/My Shop'), 'tests/CartTest.php')).toBe(
      hashOf(phpunit('/home/ci/shop'), 'tests/CartTest.php'),
    )
  })
})

describe('failures that are not the same', () => {
  it.each([
    ['another folder of the repository', 'src/admin/cart.ts'],
    ['another file', 'src/price.ts'],
  ])('keeps %s apart', (_, file) => {
    const stack = vitestStack('/home/ci/shop')
    expect(hashOf(stack.replace('src/cart.ts', file))).not.toBe(hashOf(stack))
  })

  it('keeps two packages of one repository apart when tests are named by their package', () => {
    const inPackage = (name: string): string =>
      [
        `Error: ${MESSAGE}`,
        `    at /home/ci/shop/packages/${name}/${TEST}:3:4`,
        '    at /home/ci/shop/node_modules/vitest/dist/runner.js:4:1',
      ].join('\n')
    expect(hashOf(inPackage('cart'))).not.toBe(hashOf(inPackage('price')))
  })

  it('takes a folder off only where a path starts', () => {
    const stack = vitestStack('/app')
    const roots = checkoutRoots(stack, TEST)
    expect(roots).toEqual(['/app'])
    const text = 'GET https://shop.example/app/cart failed in /srv/app/cart and /app/cart'
    expect(withoutCheckout(text, roots)).toBe(
      'GET https://shop.example/app/cart failed in /srv/app/cart and cart',
    )
  })
})

describe('checkoutRoots', () => {
  it.each([
    ['no file', vitestStack('/home/ci/shop').split('\n').slice(0, 3).join('\n'), null],
    ['a file that is not in the stack', 'Error: x\n    at /home/ci/shop/src/a.ts:1:2', TEST],
    ['a file whose name only starts alike', `Error: x\n    at /ci/${TEST}x:1:2`, TEST],
    ['an absolute file', 'Error: x\n    at /home/ci/a.ts:1:2', '/home/ci/a.ts'],
    ['an empty file', 'Error: x\n    at /home/ci/a.ts:1:2', ''],
    ['relative frames', `Error: x\n    at fn (${TEST}:1:2)`, TEST],
    ['a page in a browser', `Error: x\n    at fn (http://localhost:3000/${TEST}:1:2)`, TEST],
  ])('finds nothing for %s, and the text stays as it was', (_, stack, filePath) => {
    expect(checkoutRoots(stack, filePath)).toEqual([])
    const signature = computeErrorSignature('x', stack, { filePath })
    expect(signature).toEqual(computeErrorSignature('x', stack))
    expect(signature.formerHashes).toEqual([])
  })

  it('takes very long input', () => {
    const line = `    at ${'('.repeat(100_000)}/home/ci/${'x'.repeat(100_000)}`
    const stack = `${line}\n${' '.repeat(100_000)}${'/a'.repeat(100_000)}/${TEST}`
    expect(checkoutRoots(stack, TEST)).toHaveLength(1)
    const inside = 'x/app/ '.repeat(100_000)
    expect(withoutCheckout(inside, ['/app'])).toBe(inside)
    expect(withoutCheckout('(/app/a '.repeat(100_000), ['/app'])).toBe('(a '.repeat(100_000))
  }, 5_000)
})

describe('formerHashes', () => {
  it('has the hash the same failure had before', () => {
    const stack = `AssertionError: ${MESSAGE}\n    at /home/ci/shop/${TEST}:12:30`
    const { formerHashes, normalizedHash } = computeErrorSignature(MESSAGE, stack, {
      filePath: TEST,
    })
    expect(formerHashes).toEqual([computeErrorSignature(MESSAGE, stack).normalizedHash])
    expect(formerHashes).not.toContain(normalizedHash)
  })

  it('has the hash of each earlier release, the newest first', () => {
    const stack = 'AssertionError: x\n    at /ci/shop/tests/cart.test.ts:1:2'
    const message = 'Cannot save com.app.User@1a2b3c4.'
    const { formerHashes } = computeErrorSignature(message, stack, {
      filePath: 'tests/cart.test.ts',
    })
    expect(formerHashes).toEqual([
      'bbd0aa37fa898413605a675c1f71f79771646c7d',
      'a6ed7ecd55614b85f35b9366e77a988856e38ff4',
    ])
  })

  it('has the hash a message with an id had before', () => {
    expect(computeErrorSignature('Cannot save com.app.User@1a2b3c4.').formerHashes).toEqual([
      'bcdd92b584217409004e2d482724e524989985a8',
    ])
  })
})
