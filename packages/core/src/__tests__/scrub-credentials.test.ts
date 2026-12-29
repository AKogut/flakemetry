import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { scrubSecrets, scrubText } from '../scrub'

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const ALPHABET = `${LETTERS}0123456789${LETTERS.toUpperCase()}`
const PASSWORD = 'hunter2'
const RED = '\u001b[31m'
const PLAIN = '\u001b[39m'

const madeUp = (...pieces: string[]): string => pieces.join('')
const opaque = (length: number): string => ALPHABET.repeat(2).slice(0, length)
const jwt = (): string => madeUp('ey', 'J', opaque(20), '.ey', 'J', opaque(30), '.', opaque(43))
const basic = (login: string): string => `Basic ${Buffer.from(login).toString('base64')}`

const pem = (kind: string, lines = 4, newline = '\n', headers = ''): string =>
  [
    madeUp('-----BEG', `IN ${kind}-----`),
    ...(headers ? [headers, ''] : []),
    ...Array.from({ length: lines }, () => `${opaque(60)}+/==`),
    madeUp('-----E', `ND ${kind}-----`),
  ].join(newline)
const cutOff = (block: string): string => block.slice(0, block.lastIndexOf('-----E') - 20)

const CREDENTIALS: [kind: string, text: string, scrubbed: string][] = [
  ['an AWS secret key', `AWS_SECRET_ACCESS_KEY=${opaque(40)}`, 'AWS_SECRET_ACCESS_KEY=[REDACTED]'],
  ['an OpenAI key', madeUp('sk', '-', opaque(48)), '[REDACTED_TOKEN]'],
  [
    'an OpenAI project key',
    madeUp('sk', '-proj-', opaque(60), '_-', opaque(9)),
    '[REDACTED_TOKEN]',
  ],
  ['an OpenAI service key', madeUp('sk', '-svcacct-', opaque(60)), '[REDACTED_TOKEN]'],
  [
    'a Slack bot token',
    madeUp('xox', 'b-', '123456789012-1234567890123-', opaque(24)),
    '[REDACTED_TOKEN]',
  ],
  ['a Slack app token', madeUp('xap', 'p-1-A01-123456789-', opaque(40)), '[REDACTED_TOKEN]'],
  [
    'a fine-grained GitHub token',
    madeUp('github', '_pat_', opaque(22), '_', opaque(59)),
    '[REDACTED_TOKEN]',
  ],
  ['a GitHub user token', madeUp('gh', 'u_', opaque(36)), '[REDACTED_TOKEN]'],
  ['a GitHub app token', madeUp('gh', 's_', '123456_', jwt()), '[REDACTED_TOKEN]'],
  ['a GitLab token', madeUp('gl', 'pat-', opaque(20)), '[REDACTED_TOKEN]'],
  [
    'a routable GitLab token',
    madeUp('gl', 'pat-', opaque(27), '.01.', opaque(9)),
    '[REDACTED_TOKEN]',
  ],
  ['a JWT after a hyphen', `session-${jwt()}`, 'session-[REDACTED_JWT]'],
  ['a URL without a user', `redis://:${PASSWORD}@cache:6379`, 'redis://[REDACTED]@cache:6379'],
  [
    'a URL with an @ in its password',
    'postgres://app:p@ss:w@db:5432/app',
    'postgres://[REDACTED]@db:5432/app',
  ],
  [
    'basic authorization',
    `Authorization: ${basic('app:pass')}`,
    'Authorization: Basic [REDACTED_TOKEN]',
  ],
  [
    'basic authorization in JSON',
    `{"authorization":"${basic('app:pass')}"}`,
    '{"authorization":"Basic [REDACTED_TOKEN]"}',
  ],
  [
    'a basic login in an assertion',
    `expected '${basic('app:pass')}' to be undefined`,
    "expected 'Basic [REDACTED_TOKEN]' to be undefined",
  ],
  [
    'a login after a word that is not one',
    `Basic abcd-${basic('app:pass')}, basic ${basic('app:pass')}`,
    'Basic abcd-Basic [REDACTED_TOKEN], basic Basic [REDACTED_TOKEN]',
  ],
  ['a bearer token in base64', 'Bearer abc+def/ghi==', 'Bearer [REDACTED_TOKEN]'],
  [
    'a token in colour',
    madeUp(RED, 'gl', 'pat-', opaque(20), PLAIN),
    `${RED}[REDACTED_TOKEN]${PLAIN}`,
  ],
  ['a value in colour', `token: ${RED}'${PASSWORD}'${PLAIN}`, `token: ${RED}'[REDACTED]'${PLAIN}`],
  ['a quoted passphrase', "password: 'correct horse battery'", "password: '[REDACTED]'"],
  [
    'an escaped quote in a value',
    'password="a\\"b;c", user="bob"',
    'password="[REDACTED]", user="bob"',
  ],
  [
    'JSON in a JSON string',
    String.raw`"{\"password\":\"${PASSWORD}\",\"user\":\"bob\"}"`,
    String.raw`"{\"password\":\"[REDACTED]\",\"user\":\"bob\"}"`,
  ],
  [
    'a long value on the next line',
    `{ token:\n   '${opaque(90)}' }`,
    "{ token:\n   '[REDACTED]' }",
  ],
  ['a hash rocket', `'password' => '${PASSWORD}'`, "'password' => '[REDACTED]'"],
  ['a comparison', `assert token == '${PASSWORD}'`, "assert token == '[REDACTED]'"],
  ['a Python byte string', `{b'password': b'${PASSWORD}'}`, "{b'password': b'[REDACTED]'}"],
  ['a name after another key', `key: password=${PASSWORD}`, 'key: password=[REDACTED]'],
  [
    'a private key',
    `cannot read\n${pem('PRIVATE KEY')}\n    at load (/app/a.js:1:2)`,
    'cannot read\n[REDACTED_PRIVATE_KEY]\n    at load (/app/a.js:1:2)',
  ],
  ['an RSA private key', pem('RSA PRIVATE KEY', 25), '[REDACTED_PRIVATE_KEY]'],
  ['an OpenSSH private key', pem('OPENSSH PRIVATE KEY', 5, '\r\n'), '[REDACTED_PRIVATE_KEY]'],
  ['a PGP private key', pem('PGP PRIVATE KEY BLOCK'), '[REDACTED_PRIVATE_KEY]'],
  [
    'an encrypted private key',
    pem('RSA PRIVATE KEY', 4, '\n', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123ABCD'),
    '[REDACTED_PRIVATE_KEY]',
  ],
  [
    'a private key in JSON',
    JSON.stringify({ pem: pem('EC PRIVATE KEY'), id: 7 }),
    '{"pem":"[REDACTED_PRIVATE_KEY]","id":7}',
  ],
  [
    'a private key in JSON in a JSON string',
    JSON.stringify(JSON.stringify({ pem: pem('EC PRIVATE KEY') })),
    String.raw`"{\"pem\":\"[REDACTED_PRIVATE_KEY]\"}"`,
  ],
  [
    'a private key in a diff',
    pem('PRIVATE KEY').replaceAll('\n', '\n+ '),
    '[REDACTED_PRIVATE_KEY]',
  ],
  [
    'two private keys',
    `${pem('PRIVATE KEY')} and ${pem('RSA PRIVATE KEY')}`,
    '[REDACTED_PRIVATE_KEY] and [REDACTED_PRIVATE_KEY]',
  ],
  [
    'a private key that was cut off',
    `${cutOff(pem('PRIVATE KEY'))}\n    at load (/app/a.js:1:2)`,
    '[REDACTED_PRIVATE_KEY]\n    at load (/app/a.js:1:2)',
  ],
  [
    'a private key cut off in JSON',
    cutOff(JSON.stringify({ pem: pem('PRIVATE KEY') })),
    '{"pem":"[REDACTED_PRIVATE_KEY]',
  ],
]

const NAMES = [
  'SECRET',
  'KEY',
  'TOKEN',
  'PASSWORD',
  'CLIENT_SECRET',
  'STRIPE_KEY',
  'APIKEY',
  'PRIMARY_KEY',
  'GITLAB_TOKEN',
  'MY_OWN_DB_PASSWORD',
  'clientSecret',
  'stripeKey',
  'sessionToken',
  'userPassword',
  'client_secret',
  'license_key',
  'x-api-key',
  'Ocp-Apim-Subscription-Key',
  'spring.datasource.password',
  'stripe.api.key',
]

const ORDINARY: [kind: string, text: string][] = [
  ['an assertion', 'expected token to be defined'],
  ['an assertion on a call', "expect(token).toBe('abc')"],
  ['an assertion that compares names', 'assert token == expected_token'],
  ['a sentence', 'the secret is kept, the key is found, the password is wrong'],
  ['a rule for passwords', 'password: must be at least 8 characters'],
  ['a validation message', "{ password: 'Password is required', token: 'must not be empty' }"],
  ['a validation message in JSON', '{"password":"must contain a digit"}'],
  ['a parser error', 'Invalid token: expected 3 parts but got 2'],
  ['an unexpected token', `SyntaxError: Unexpected token '<', "<!DOCTYPE "... is not valid JSON`],
  ['an error code', 'invalid_token: The access token expired'],
  ['an error class', 'InvalidToken: Signature verification failed'],
  ['an S3 error', 'NoSuchKey: The specified key does not exist.'],
  ['a missing property', "Cannot read properties of undefined (reading 'token')"],
  ['a stack frame', '    at getToken (/app/src/token.ts:12:5)'],
  ['a method in a stack frame', '    at async Password.verify (/app/password.js:3:1)'],
  ['a stack after a colon', 'Error: Invalid token:\n    at parse (/app/a.js:1:2)'],
  ['a C++ or PHP method', 'Token::verify() in ApiKey::parse'],
  ['a pytest node', 'tests/test_auth.py::test_token::test_expired'],
  ['a diff of nothing', '- token: undefined\n+ token: null'],
  ['a diff of keys', '- key: 1\n+ key: 2'],
  ['a key and a value', "{ key: 'name', value: 'x' }"],
  ['a key in JSON', '{"key": "name"}'],
  ['a type', "Type '{ password: string; token?: string | null }' is not assignable"],
  ['an empty value', `{ password: '', token: "" }`],
  ['an object', 'token: {\n  id: 1'],
  ['a function', '{ refreshToken: [Function: refreshToken] }'],
  ['a matcher', "expected '' to deeply equal { token: StringMatching /.+/ }"],
  ['a flag', '{ metaKey: false, ctrlKey: true, hasPassword: true }'],
  ['an unset variable', 'SOME_TOKEN=\nNEXT=1'],
  ['a React key', '<Row key="row-1" /> <li key={item.id}>'],
  ['a query key', "{ queryKey: ['users', 1], cacheKey: 'users:1' }"],
  ['a translation key', "Missing translation key: home.title, translationKey: 'home.title'"],
  ['a SQL key', 'primary key: id, PRIMARY KEY ("id"), foreign_key: user_id'],
  ['a duplicate key', 'duplicate key value violates unique constraint "users_pkey"'],
  ['a keyboard key', 'Press the Enter key: it submits, hotkey: ctrl+k'],
  ['words that end in key', 'monkey: 1, turkey: 2, passkeys: 3'],
  ['counts', 'tokens: 5, maxTokens: 10, passwords: 3'],
  ['a selector', "waiting for locator('#password:visible')"],
  ['a label', "getByLabel('Password:') <label>Password:</label>"],
  ['a list of labels', "['password:', 'token:']"],
  ['a line of code', 'const token = await login(page)\ntoken = get_token()'],
  ['a comparison in code', 'if (token === undefined || token !== other) return'],
  ['an arrow function', 'tokens.map(token => token.id)'],
  ['the word basic', 'Basic validation failed, basic information: none'],
  ['a scheme', 'Bearer authentication is required, Authorization: basic authentication'],
  ['a challenge', 'WWW-Authenticate: Bearer realm="api"'],
  ['a development server', 'GET http://localhost:3000/@vite/client'],
  ['a package path', 'node_modules/.pnpm/vitest@5.1.2/node_modules/vitest'],
  ['an address after a URL', '["http://localhost:3000","a@b.com"]'],
  ['a public key', pem('PUBLIC KEY')],
  ['a certificate', pem('CERTIFICATE')],
  [
    'a message about the markers',
    madeUp(
      'must start with -----BEG',
      'IN PRIVATE KEY----- and end with -----E',
      'ND PRIVATE KEY-----',
    ),
  ],
  ['a marker alone', madeUp('expected -----BEG', 'IN PRIVATE KEY-----, got an empty file')],
  ['class names', 'sk-fading-circle sk-loading-spinner-container glass-morphism-container-wide'],
]

describe('the credentials an error can hold', () => {
  it.each(CREDENTIALS)('takes out %s', (_kind, text, scrubbed) => {
    expect(scrubSecrets(text)).toBe(scrubbed)
  })

  it.each(NAMES)('takes out what %s is set to', (name) => {
    for (const separator of ['=', ': ', ' = ']) {
      if (name === 'KEY' && separator !== '=') continue
      for (const quote of ['', "'", '"']) {
        expect(scrubSecrets(`${name}${separator}${quote}${PASSWORD}${quote}`)).toBe(
          `${name}${separator}${quote}[REDACTED]${quote}`,
        )
      }
    }
  })

  it('changes nothing the second time, so a signature is the same from stored text', () => {
    for (const [, text] of CREDENTIALS) {
      const stored = scrubSecrets(text)
      expect(scrubSecrets(stored)).toBe(stored)
      expect(scrubText(stored)).toBe(scrubText(text))
    }
  })

  it('changes nothing the second time in any text made of such pieces', () => {
    const pieces = [
      ...['token', 'password', 'apiKey', 'API_KEY', 'key', 'authorization', 'Bearer', 'basic'],
      ...['=', ':', ': ', ' = ', '==', '=>', '"', "'", '\\', '\\"', ' ', '\n', ',', '{', '}', '['],
      ...['//', '@', '-', '.', 'is', 'null', PASSWORD, RED, opaque(20), jwt(), basic('a:b')],
    ]
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...pieces), { maxLength: 14 }), (parts) => {
        const stored = scrubSecrets(parts.join(''))
        expect(scrubSecrets(stored)).toBe(stored)
      }),
      {
        numRuns: 5_000,
        examples: [
          [['token', ':', basic('a:b'), '-', basic('a:b')]],
          [['password', ': ', 'basic', ' ', basic('a:b')]],
          [['password', '=', '\\"', 'token', ' = ', 'is']],
          [['//', 'apiKey', ':', '//', RED, '@']],
        ],
      },
    )
  })
})

describe('the ordinary text of an error', () => {
  it.each(ORDINARY)('keeps %s', (_kind, text) => {
    expect(scrubSecrets(text)).toBe(text)
  })
})

describe('hostile text', () => {
  const SHORT = 8 * 1024
  const TIMES_LONGER = 8
  const MOST_GROWTH = 3 * TIMES_LONGER
  const LEAST_ROUNDS = 5

  type TextOf = (size: number) => string

  const fill =
    (unit: string, head = '', tail = ''): TextOf =>
    (size) =>
      head + unit.repeat(Math.ceil(size / unit.length)) + tail

  const processorTime = (work: () => void): number => {
    const before = process.cpuUsage()
    work()
    const { user, system } = process.cpuUsage(before)
    return user + system
  }

  const growthOf = (
    work: (text: string) => void,
    textOf: TextOf,
    { size = SHORT, mostRounds = 50 } = {},
  ): number => {
    const short = textOf(size)
    const long = textOf(size * TIMES_LONGER)
    work(long)
    const least = { short: Infinity, long: Infinity }
    let growth = Infinity
    for (let round = 0; round < mostRounds; round += 1) {
      const inParts = processorTime(() => {
        for (let copy = 0; copy < TIMES_LONGER; copy += 1) work(short)
      })
      const atOnce = processorTime(() => work(long))
      least.short = Math.min(least.short, inParts)
      least.long = Math.min(least.long, atOnce)
      growth = (least.long / least.short) * TIMES_LONGER
      if (round + 1 >= LEAST_ROUNDS && growth < MOST_GROWTH) break
    }
    return growth
  }

  it.each([
    ['one long word', fill('a')],
    ['words joined by dots', fill('a.')],
    ['an address that never ends', fill('a.', 'a@')],
    ['URLs without an end', fill('//:a')],
    ['AWS prefixes', fill('AKIA')],
    ['token prefixes', fill('sk-')],
    ['a token of dots', fill('.a', madeUp('gl', 'pat-', opaque(20)))],
    ['JWT heads', fill('eyJ-')],
    ['JWT heads with a body', fill('eyJaaaaaa-')],
    ['JWT parts', fill('aaaaaa.')],
    ['schemes', fill('basic ')],
    ['headers', fill('authorization: basic ')],
    ['colours', fill('\u001b[1m', 'token:')],
    ['a colour without an end', fill('1', '\u001b[')],
    ['names', fill('token')],
    ['names of keys', fill('_key')],
    ['names and separators', fill('token = ')],
    ['names and open quotes', fill('token="')],
    ['names and escaped quotes', fill('a_key=\\"')],
    ['backslashes in a value', fill('\\', 'token="')],
    ['a sentence in a value', fill('no ', 'token="')],
    ['spaces after a name', fill(' ', 'token')],
    ['names of errors', fill('NoSuchKey: ')],
    ['private keys without an end', fill(madeUp('-----BEG', 'IN PRIVATE KEY-----'))],
    ['a private key without an end', fill('a', madeUp('-----BEG', 'IN PRIVATE KEY-----'))],
    ['hyphens in a private key', fill('-a', madeUp('-----BEG', 'IN PRIVATE KEY-----'))],
    ['line breaks in a private key', fill('\n', madeUp('-----BEG', 'IN PRIVATE KEY-----'))],
    ['backslashes in a private key', fill('\\', madeUp('-----BEG', 'IN PRIVATE KEY-----'))],
  ])('takes time in proportion to its length: %s', (_kind, textOf) => {
    expect(growthOf(scrubText, textOf)).toBeLessThan(MOST_GROWTH)
  })

  it('notices time that grows with the square of the length', () => {
    const squared = (text: string): string => text.replace(/a+b/g, '')
    const growth = growthOf(squared, fill('a'), { size: 1024, mostRounds: LEAST_ROUNDS })
    expect(growth).toBeGreaterThan(MOST_GROWTH)
  })
})
