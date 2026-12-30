import { describe, expect, it } from 'vitest'

import { errorTokens, jaccard, nearestCluster, tokenizeError } from '../clustering'
import { MAX_STORED_NAME_BYTES } from '../names'

describe('tokenizeError', () => {
  it('drops numbers and hex so timeout-value variants collapse', () => {
    const a = tokenizeError('locator.click: Timeout 30000ms exceeded')
    const b = tokenizeError('locator.click: Timeout 45000ms exceeded')
    expect(jaccard(a, b)).toBe(1)
  })

  it('keeps distinct wording apart', () => {
    const a = tokenizeError('Timeout 30000ms exceeded waiting for selector')
    const b = tokenizeError('Received status 500 Internal Server Error')
    expect(jaccard(a, b)).toBeLessThan(0.2)
  })

  it('cuts a word that is too long for an index, and keeps it apart from one with the same start', () => {
    const word = 'xyz'.repeat(2000)
    const [stored, other] = tokenizeError(`${word}q ${word}w`)

    expect(Buffer.byteLength(stored!)).toBe(MAX_STORED_NAME_BYTES)
    expect(other).not.toBe(stored)
    expect(tokenizeError(`again ${word}q`)).toContain(stored)
  })

  it('leaves out a dump of several megabytes and keeps the words around it', () => {
    const dump = 'deadbeef'.repeat(900_000)
    expect([...tokenizeError(`payload ${dump} differs`)]).toEqual(['payload', 'differs'])
  })

  it('leaves out eight hexadecimal digits in a row, but not seven', () => {
    expect([...tokenizeError('deadbeef facade1 cafebab')]).toEqual(['facade', 'cafebab'])
  })
})

describe('tokenizeError in other languages', () => {
  it.each([
    ['Ukrainian', 'Помилка: кнопку оплати не знайдено', 'Помилка: сервер бази даних зупинено'],
    ['Greek', 'Το κουμπί πληρωμής δεν βρέθηκε', 'Ο διακομιστής βάσης σταμάτησε'],
    ['Chinese', '找不到 支付 按钮', '数据库 连接 失败'],
    ['Korean', '결제 버튼 없음', '서버 연결 실패'],
  ])('keeps different %s errors apart and finds a similar one', (_language, message, other) => {
    const words = errorTokens(`Error: ${message}`)
    expect(words.size).toBeGreaterThan(1)
    expect(jaccard(words, errorTokens(`Error: ${other}`))).toBeLessThan(0.5)
    expect(jaccard(words, errorTokens(`Error: ${message} 42`))).toBe(1)
  })

  it('keeps an accented word whole, however its letters are written', () => {
    const message = 'Schaltfläche für Überweisung'
    expect([...tokenizeError(message)]).toEqual(['schaltfläche', 'für', 'überweisung'])
    expect(tokenizeError(message.normalize('NFD'))).toEqual(tokenizeError(message))
  })

  it('splits text in ASCII words as before, with any signs around them', () => {
    const before = (text: string) =>
      new Set(
        text
          .toLowerCase()
          .split(/[^a-z]+/)
          .filter((word) => word.length >= 3),
      )
    for (const text of [
      'locator.click: Timeout exceeded\n  waiting for #pay_button',
      'suite › case “quoted” … × failed — again',
      'expect(received).toBe(expected) // Object.is equality',
      'it is ok',
    ]) {
      expect(tokenizeError(text)).toEqual(before(text))
    }
  })

  it('reads a very long run of one letter at once', () => {
    const startedAt = performance.now()
    tokenizeError(`${'я'.repeat(200_000)} ${'x'.repeat(200_000)} ${'\u0301'.repeat(200_000)}`)
    expect(performance.now() - startedAt).toBeLessThan(5_000)
  })
})

describe('nearestCluster', () => {
  const candidates = [
    { clusterId: 'cluster-timeout', tokens: errorTokens('Timeout 30000ms exceeded on click') },
    { clusterId: 'cluster-http', tokens: errorTokens('Request failed with status 500') },
  ]

  it('matches a paraphrased failure to the nearest cluster above the threshold', () => {
    const target = errorTokens('Timeout 12000ms exceeded on click')
    const match = nearestCluster(target, candidates, 0.5)
    expect(match?.candidate.clusterId).toBe('cluster-timeout')
  })

  it('returns null when nothing clears the threshold', () => {
    const target = errorTokens('Element is not attached to the DOM')
    expect(nearestCluster(target, candidates, 0.5)).toBeNull()
  })

  it('honours a tunable threshold', () => {
    const target = errorTokens('Timeout 12000ms exceeded')
    expect(nearestCluster(target, candidates, 0.99)).toBeNull()
    expect(nearestCluster(target, candidates, 0.3)?.candidate.clusterId).toBe('cluster-timeout')
  })
})
