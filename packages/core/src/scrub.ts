export interface ScrubbableError {
  type?: string | null
  message: string
  stack?: string | null
}

type Rule = { pattern: RegExp; replace: string | ((match: string, ...groups: string[]) => string) }

const oneOf = (words: readonly string[]): string => `(?:${words.join('|')})`

const inAnyCase = (words: string): string =>
  oneOf(
    words
      .split(' ')
      .flatMap((word) => [word, word[0]!.toUpperCase() + word.slice(1), word.toUpperCase()]),
  )

const atLeast = (length: number, character: string): string =>
  `(?=${character}{${length}})${character}+`

const COLOUR = String.raw`(?:\u001b\[[\d;]*m)*`
const WORD_START = String.raw`(?:\b|(?<=\u001b\[[\d;]{0,12}m))`

const OPAQUE = atLeast(16, String.raw`[\w-]`)
const FURTHER_PARTS = String.raw`(?:\.[\w-]+){0,4}`

const LETTER_OR_DIGIT = '[A-Za-z0-9]'
const HEX_DIGIT = '[A-Fa-f0-9]'

const TOKEN_SHAPES: readonly (readonly [start: string, rest: string])[] = [
  ['(?:fmk|gh[oprsu])_', `${OPAQUE}${FURTHER_PARTS}`],
  ['github_pat_', OPAQUE],
  ['gl(?:pat|oas|dt|rt|cbt|ptt|ft|imt|agent|soat)-', `${OPAQUE}${FURTHER_PARTS}`],
  ['(?:xox[a-z]|xapp)-', atLeast(16, String.raw`[\w%-]`)],
  ['sk-', `(?:ant|proj|svcacct|admin|or-v1)-${OPAQUE}`],
  ['sk-', atLeast(16, LETTER_OR_DIGIT)],
  ['[sr]k_(?:live|test)_', atLeast(16, LETTER_OR_DIGIT)],
  ['whsec_', atLeast(24, '[A-Za-z0-9+/=]')],
  ['npm_', atLeast(30, LETTER_OR_DIGIT)],
  ['pypi-AgE', OPAQUE],
  ['AIza', atLeast(30, String.raw`[\w-]`)],
  [String.raw`ya29\.`, `${OPAQUE}${FURTHER_PARTS}`],
  ['GOCSPX-', OPAQUE],
  [String.raw`SG\.`, String.raw`${OPAQUE}\.${OPAQUE}`],
  ['hf_', atLeast(30, LETTER_OR_DIGIT)],
  ['do[opr]_v1_', atLeast(32, HEX_DIGIT)],
  ['shp(?:at|ca|pa|ss|ua)_', atLeast(24, HEX_DIGIT)],
  ['dckr_[op]at_', OPAQUE],
  ['AT[AC]TT3', atLeast(16, String.raw`[\w=-]`)],
  ['lin_(?:api|oauth)_', atLeast(24, LETTER_OR_DIGIT)],
]

const PROVIDER_TOKEN = oneOf(TOKEN_SHAPES.map(([start, rest]) => start + rest))

const JWT_PART = atLeast(6, String.raw`[\w-]`)
const JWT = String.raw`eyJ${JWT_PART}\.${JWT_PART}\.${JWT_PART}`
const JWT_AHEAD = String.raw`(?:(?<![\w-])|(?<=\u001b\[[\d;]{0,12}m))(?=[\w-]+\.[\w-]{6})`

const KEY_KIND = String.raw`(?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----`
const BETWEEN_MARKERS = String.raw`[^-]*(?:-(?!----)[^-]*){0,400}`
const KEY_LINE_BREAK = String.raw`(?:\s|\\{1,3}[nr])`
const KEY_LINE = String.raw`[A-Za-z0-9+/=]{16,}`
const PRIVATE_KEY = `-----BEGIN ${KEY_KIND}(?:${BETWEEN_MARKERS}-----END ${KEY_KIND}|${KEY_LINE_BREAK}*${KEY_LINE}(?:${KEY_LINE_BREAK}+${KEY_LINE})*)`

const holdsAKey = (block: string): boolean => /[A-Za-z0-9+/=]{16}/.test(block)

const NOT_A_SCHEME_IN_PROSE = String.raw`(?!(?:auth|authentication|authorization|credentials)\b)`

const LOGIN = atLeast(4, String.raw`(?:(?!\bbasic\s)[\w+/-])`)

const isLogin = (encoded: string): boolean =>
  /^[\x20-\x7e]*:[\x20-\x7e]*$/.test(Buffer.from(encoded, 'base64').toString('latin1'))

const SECRET_WORD = String.raw`(?:secret|token|password|passwd|pwd|(?:api|access|secret|private|auth|signing|encryption)[._-]?key)`

const KEY_OF_NO_LOCK = inAnyCase(
  'primary foreign unique composite partition routing sort group row column item object cache query mutation translation locale i18n message label lookup idempotency public',
)

const SECRET_KEY = oneOf([
  String.raw`(?<=\w-?)KEY`,
  'KEY(?==)',
  String.raw`(?:(?<=\w[_-])[kK]ey|(?<=[a-z0-9])Key)(?<!${KEY_OF_NO_LOCK}[_-]?[kK]ey)`,
])

const ERROR_KIND = inAnyCase('invalid missing duplicate unexpected unknown such')
const ERROR_SUBJECT = inAnyCase('secret token password key')
const NOT_AN_ERROR_NAME = String.raw`(?!(?<=${ERROR_KIND}[_-]?${ERROR_SUBJECT}):\s)`

const SENTENCE_WORD = inAnyCase(
  'is are was must should can cannot not no the your please required invalid incorrect wrong missing expired expected unexpected received got enter match least',
)

const LITERAL = inAnyCase(
  'undefined null true false none nil nan string number boolean object any unknown never void bytes str int bool',
)

const NOT_A_VALUE = `(?!${oneOf([
  String.raw`${LITERAL}[.!?]?(?:[\s"',;)}\]|<]|$)`,
  String.raw`${SENTENCE_WORD}[ \t]+\S`,
  String.raw`(?:await|new|yield|async|function)[ \t]`,
  String.raw`(?<=\s=\s)[A-Za-z_$][A-Za-z_$.]*\(`,
  String.raw`(?:Any<|Anything\b|(?:Not)?(?:String|Object|Array)(?:Matching|Containing)\b|expect\.)`,
  String.raw`\[(?:Function|AsyncFunction|Object|Array|Getter|Circular)\b`,
  String.raw`(?<=\w:)(?:visible|hidden|focus|checked|disabled|enabled|hover|active|first|last|empty|invalid|valid|required|nth|not|has|is)\b`,
  String.raw`[[\](){}<>]+(?:[\s"',;]|$)`,
  String.raw`<\/`,
  String.raw`(?:\\+|[bBrRuU]{1,2})["']`,
])})`

const MOST_ESCAPES = 1_000

interface Quote {
  open: string
  inside: string
  escapes?: boolean
}

const QUOTES: Quote[] = [
  { open: '[bBrRuU]{0,2}"', inside: String.raw`[^"\\\r\n]`, escapes: true },
  { open: "[bBrRuU]{0,2}'", inside: String.raw`[^'\\\r\n]`, escapes: true },
  { open: String.raw`\\{1,3}["']`, inside: String.raw`[^"'\\\r\n]` },
]

const quotedValue = ({ open, inside, escapes }: Quote): string => {
  const rest = escapes ? String.raw`(?:\\.${inside}*){0,${MOST_ESCAPES}}` : ''
  const isSentence = String.raw`(?=${inside}*?\s)${inside}*?\b${SENTENCE_WORD}\b`
  return String.raw`${open})(?![\s,;)}\]]|${isSentence})(?=[^"'\r\n])${inside}*${rest}`
}

const elementNamed = (name: string): string =>
  String.raw`(<[\w.:-]*${name}(?:\s[^<>]*)?>\s*(?:<!\[CDATA\[)?)${NOT_A_VALUE}[^<\]\s][^<\]]*(?=<\/|\]\]>)`

const valuesNamed = (name: string, flags: string): Rule[] => {
  const named = String.raw`${name}${NOT_AN_ERROR_NAME}\\{0,3}["']?${COLOUR}`
  const assignedToQuote = String.raw`${named}\s*(?:[!=]={1,2}|=>|:=|[:=])\s*${COLOUR}`
  const assigned = String.raw`${named}[ \t]*(?::=|:(?![:=])|=(?![=>]))[ \t]*${COLOUR}`
  const value = String.raw`${NOT_A_VALUE}[^"'\s,;)}\u001b]+`
  return [
    ...QUOTES.map((quote) => `(${assignedToQuote}${quotedValue(quote)}`),
    `(${assigned})${value}`,
    elementNamed(name),
  ].map((pattern) => ({ pattern: new RegExp(pattern, flags), replace: '$1[REDACTED]' }))
}

const OPTION = String.raw`(?<![\w-])--?[\w-]*${SECRET_WORD}[ \t]+${COLOUR}`
const OPTION_VALUE = String.raw`(?!-)${NOT_A_VALUE}[^\s"'\\,;(){}[\]<>|\u001b]+`
const END_OF_AN_OPTION = String.raw`[ \t]*(?:$|[\r\n"'\\|&;)]|[ \t]-)`

const PROSE_AFTER_AN_OPTION =
  /^(?:[A-Z_]+|flag|options?|argument|parameter|value|and|or|in)[.:!?]*$/
const ONLY_LETTERS = /^[A-Za-z]+[.:!?]*$/

const isOptionValue = (value: string, isLast: boolean): boolean =>
  !PROSE_AFTER_AN_OPTION.test(value) && (isLast || !ONLY_LETTERS.test(value))

const OPTION_RULES: Rule[] = [
  ...QUOTES.map((quote) => ({
    pattern: new RegExp(`(${OPTION}${quotedValue(quote)}`, 'gi'),
    replace: '$1[REDACTED]',
  })),
  {
    pattern: new RegExp(`(${OPTION})(${OPTION_VALUE})(?=(${END_OF_AN_OPTION})?)`, 'gi'),
    replace: (match, option, value, end) =>
      isOptionValue(value!, end !== undefined) ? `${option}[REDACTED]` : match,
  },
]

const CURL_COMMAND = /\bcurl\b(?:\\\r?\n|[^\r\n])*/g
const CURL_LOGIN = String.raw`\s(?:-[uU]|--(?:proxy-)?user)(?:\s+|=)?`
const CURL_PASSWORDS = [
  new RegExp(String.raw`(${CURL_LOGIN}\\{0,3}["'][^\s"'\\:]+:)[^"'\\\r\n]+`, 'g'),
  new RegExp(String.raw`(${CURL_LOGIN}[^\s"'\\:]+:)[^\s"'\\]+`, 'g'),
]

const withoutCurlPasswords = (command: string): string =>
  CURL_PASSWORDS.reduce((text, pattern) => text.replace(pattern, '$1[REDACTED]'), command)

const COOKIE_FIELD = String.raw`(?:set-)?cookie\\{0,3}["']?\s*(?:=>|[:=])\s*`
const COOKIE_LIST = new RegExp(
  String.raw`(${COOKIE_FIELD})(\[(?:[\s,]*\\{0,3}["'][^"'\\\r\n]*\\{0,3}["'])+)`,
  'gi',
)
const COOKIE_HEADER = new RegExp(
  String.raw`((?:--cookie[\s=]+|${COOKIE_FIELD})\\{0,3}["']?${COLOUR})([^\s"'\\:;,=]+=[^"'\\\r\n]*)`,
  'gi',
)
const COOKIE = /(?<![^\s;,"'\\[])([^\s;,="'\\[]+)=([^\s;,"'\\]+)/g
const COOKIE_ATTRIBUTE = /^(?:path|domain|expires|max-age|samesite|priority|version)$/i

const withoutCookieValues = (cookies: string): string =>
  cookies.replace(COOKIE, (cookie, name) =>
    COOKIE_ATTRIBUTE.test(name) ? cookie : `${name}=[REDACTED]`,
  )

const SIGNATURE_IN_QUERY = String.raw`(?:[?&;]|u0026)(?:sig|signature|x-(?:amz|goog)-signature)=`

const SECRET_RULES: Rule[] = [
  {
    pattern: new RegExp(PRIVATE_KEY, 'g'),
    replace: (block) => (holdsAKey(block) ? '[REDACTED_PRIVATE_KEY]' : block),
  },
  { pattern: /\/\/[^/\s:@"'<>]*:[^/\s"'<>]+@/g, replace: '//[REDACTED]@' },
  { pattern: /(https?:\/\/)(?!git@)[\w.~%+=-]+@/gi, replace: '$1[REDACTED]@' },
  {
    pattern: new RegExp(
      String.raw`(hooks\.slack\.com\/(?:services|workflows|triggers)\/)${atLeast(16, String.raw`[\w/-]`)}`,
      'gi',
    ),
    replace: '$1[REDACTED]',
  },
  {
    pattern: /(discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/)[\w-]+/gi,
    replace: '$1[REDACTED]',
  },
  {
    pattern: new RegExp(
      String.raw`(\.office(?:365)?\.com\/webhook(?:b2)?\/)${atLeast(16, String.raw`[\w@/-]`)}`,
      'gi',
    ),
    replace: '$1[REDACTED]',
  },
  { pattern: /(\/bot\d+:)[\w-]{16,}/g, replace: '$1[REDACTED]' },
  {
    pattern: new RegExp(
      String.raw`(${SIGNATURE_IN_QUERY})${atLeast(16, String.raw`[\w%+/=.~-]`)}`,
      'gi',
    ),
    replace: '$1[REDACTED]',
  },
  ...[COOKIE_LIST, COOKIE_HEADER].map((pattern) => ({
    pattern,
    replace: (_match: string, name?: string, cookies = '') =>
      `${name}${withoutCookieValues(cookies)}`,
  })),
  { pattern: CURL_COMMAND, replace: withoutCurlPasswords },
  {
    pattern: new RegExp(String.raw`${WORD_START}(?:AKIA|ASIA)[0-9A-Z]{16}\b`, 'g'),
    replace: '[REDACTED_AWS_KEY]',
  },
  {
    pattern: new RegExp(`${WORD_START}${PROVIDER_TOKEN}`, 'g'),
    replace: '[REDACTED_TOKEN]',
  },
  {
    pattern: new RegExp(String.raw`${JWT_AHEAD}((?:[\w-]*?-)??)${JWT}`, 'g'),
    replace: '$1[REDACTED_JWT]',
  },
  {
    pattern: new RegExp(
      String.raw`${WORD_START}bearer\s+${NOT_A_SCHEME_IN_PROSE}${atLeast(8, String.raw`[\w.~+/=-]`)}`,
      'gi',
    ),
    replace: 'Bearer [REDACTED_TOKEN]',
  },
  {
    pattern: new RegExp(
      String.raw`(authorization\\{0,3}["']?\s*[:=]\s*\\{0,3}["']?basic\s+)${NOT_A_SCHEME_IN_PROSE}[^"'\\\s,;)}]+`,
      'gi',
    ),
    replace: '$1[REDACTED_TOKEN]',
  },
  {
    pattern: new RegExp(String.raw`${WORD_START}(basic\s+)(${LOGIN}={0,2})`, 'gi'),
    replace: (match, scheme, login) => (isLogin(login!) ? `${scheme}[REDACTED_TOKEN]` : match),
  },
  {
    pattern: new RegExp(
      String.raw`(authorization\\{0,3}["']?\s*[:=]\s*\\{0,3}["']?(?:token|api-?key)\s+)(?=[\w.~+/=-]*\d)${atLeast(8, String.raw`[\w.~+/=-]`)}`,
      'gi',
    ),
    replace: '$1[REDACTED_TOKEN]',
  },
  ...valuesNamed(SECRET_WORD, 'gi'),
  ...valuesNamed(SECRET_KEY, 'g'),
  ...OPTION_RULES,
]

const SECRET_NAME = new RegExp(`(?:${SECRET_WORD}|authorization|cookie)$`, 'i')
const SECRET_KEY_NAME = new RegExp(`${SECRET_KEY}$`)

export const isSecretName = (name: string): boolean =>
  SECRET_NAME.test(name) || SECRET_KEY_NAME.test(name)

const PERSONAL_RULES: Rule[] = [
  {
    pattern: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    replace: '[REDACTED_EMAIL]',
  },
  {
    pattern: /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g,
    replace: '[REDACTED_IP]',
  },
  { pattern: /(\/(?:Users|home)\/)[^/\s]+/g, replace: '$1[REDACTED]' },
  { pattern: /([A-Za-z]:\\Users\\)[^\\\s]+/g, replace: '$1[REDACTED]' },
]

const applyRules = (input: string, rules: readonly Rule[]): string =>
  rules.reduce(
    (text, { pattern, replace }) =>
      typeof replace === 'string' ? text.replace(pattern, replace) : text.replace(pattern, replace),
    input,
  )

const MOST_PASSES = 5

const applySecretRules = (input: string): string => {
  let text = input
  for (let pass = 0; pass < MOST_PASSES; pass += 1) {
    const scrubbed = applyRules(text, SECRET_RULES)
    if (scrubbed === text) break
    text = scrubbed
  }
  return text
}

const COLOUR_CODE = String.raw`\u001b\[[\d;]{0,24}m`
const COLOURS = `(?:${COLOUR_CODE})+`
const REST_IN_ANOTHER_COLOUR = new RegExp(
  String.raw`(\[REDACTED(?:_[A-Z_]+)?\])(?:${COLOURS}[\w-]+)+`,
  'g',
)
const COLOURS_IN_A_WORD = new RegExp(
  String.raw`(?<=[\w-])(?<!${COLOUR_CODE})${COLOURS}(?=[\w-])`,
  'g',
)

const applySecretRulesAcrossColours = (input: string): string => {
  const scrubbed = applySecretRules(input).replace(REST_IN_ANOTHER_COLOUR, '$1')
  const joined = scrubbed.replace(COLOURS_IN_A_WORD, '')
  const scrubbedAgain = applySecretRules(joined)
  return scrubbedAgain === joined ? scrubbed : scrubbedAgain
}

const SIGN_OF_A_SECRET_WORD =
  /secret|token|passw|pwd|key|bearer|basic|cookie|authorization|curl|webhook|hooks\.slack|sig(?:nature)?=|\/bot\d|@/i
const SIGN_OF_A_TOKEN = new RegExp(
  oneOf(['-----BEGIN', 'A[KS]IA', 'eyJ', ...TOKEN_SHAPES.map(([start]) => start)]),
)
const ESCAPE = '\u001b'

/** Removes credentials and leaves the rest, so a stored error still says what failed. */
export const scrubSecrets = (input: string): string => {
  if (input.includes(ESCAPE)) return applySecretRulesAcrossColours(input)
  if (!SIGN_OF_A_SECRET_WORD.test(input) && !SIGN_OF_A_TOKEN.test(input)) return input
  return applySecretRules(input)
}

/** Removes credentials and personal data: what a model or an error signature may see. */
export const scrubText = (input: string): string => applyRules(scrubSecrets(input), PERSONAL_RULES)

export const scrubError = (error: ScrubbableError): ScrubbableError => ({
  type: error.type == null ? null : scrubText(error.type),
  message: scrubText(error.message),
  stack: error.stack == null ? error.stack : scrubText(error.stack),
})
