import { describe, expect, it } from 'vitest'

import { distinctArtifactNames, sanitizeObjectKeySegment } from '../ingestion'

const namesOf = (...names: string[]): string[] =>
  distinctArtifactNames(names.map((name) => ({ executionIndex: 0, name })))

const objectsOf = (names: string[]): string[] => names.map(sanitizeObjectKeySegment)

describe('distinctArtifactNames', () => {
  it('leaves names alone when each already gets an object of its own', () => {
    const names = ['shot.png', 'trace file.zip', '../log.txt', 'видео', 'x'.repeat(300)]
    expect(namesOf(...names)).toEqual(names)
  })

  it('numbers a repeated name and keeps the extension at the end', () => {
    expect(namesOf('shot.png', 'shot.png', 'shot.png')).toEqual([
      'shot.png',
      'shot-2.png',
      'shot-3.png',
    ])
    expect(namesOf('screenshot', 'screenshot')).toEqual(['screenshot', 'screenshot-2'])
  })

  it('tells apart names that become one object', () => {
    expect(namesOf('log file.txt', 'log-file.txt', 'log/file.txt')).toEqual([
      'log file.txt',
      'log-file-2.txt',
      'log-file-3.txt',
    ])
    expect(namesOf('скриншот.png', '截图.png')).toEqual(['скриншот.png', 'artifact-2.png'])
  })

  it('does not take a name another attachment already has', () => {
    const names = namesOf('shot', 'shot', 'shot-2', 'shot', 'shot 2')
    expect(names).toEqual(['shot', 'shot-3', 'shot-2', 'shot-4', 'shot-2-2'])
    expect(new Set(objectsOf(names)).size).toBe(names.length)
  })

  it('tells apart long names that end differently', () => {
    const long = 'x'.repeat(130)
    const names = namesOf(`${long}a.png`, `${long}b.png`, `${long}c.zip`)
    const objects = objectsOf(names)

    expect(names[0]).toBe(`${long}a.png`)
    expect(new Set(objects).size).toBe(3)
    expect(objects[1]).toMatch(/-2\.png$/)
    expect(objects[2]).toMatch(/-3\.zip$/)
  })

  it('lets two executions use one name', () => {
    expect(
      distinctArtifactNames([
        { executionIndex: 0, name: 'shot' },
        { executionIndex: 1, name: 'shot' },
        { executionIndex: 0, name: 'shot' },
      ]),
    ).toEqual(['shot', 'shot', 'shot-2'])
  })
})
